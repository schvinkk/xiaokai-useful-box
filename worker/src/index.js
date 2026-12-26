import { buildPrompt, countChars, MAX_CHARS, PREVIEW_CHARS } from './rewrite.js';

// 小K的小匣子 · Cloudflare Worker
// 职责：托管静态站 + 反代 Supabase（国内直连 supabase.co 不稳时走这里）
// 部署：wrangler deploy（见 wrangler.toml）

const SB_URL = "https://kcbnsjcrhnekkltdxuhi.supabase.co";
const SB_PUBLISHABLE = "sb_publishable_nNevNYbq2AgP-fpE4UDpkw_Xq4XYcK6";
const RATE_LIMIT = 600;
const WINDOW_MS = 60_000;

// 只允许自家站点与本机调试跨域；空数组以外的站点一律不给 CORS 头
const ALLOWED_ORIGINS = [
  "https://xiaokai-useful-box.us.ci",
  "https://schvinkk.github.io",
  "http://localhost:8788",
  "http://localhost:8971",
  "http://127.0.0.1:8971",
  "http://127.0.0.1:8788",
];

export class RateLimiter {
  constructor(state) {
    this.storage = state.storage;
  }
  async fetch() {
    const bucket = Math.floor(Date.now() / WINDOW_MS);
    const bump = async (store) => {
      const rec = await store.get("rl");
      const n = rec && rec.bucket === bucket ? rec.count : 0;
      await store.put("rl", { bucket, count: n + 1 }, { expirationTtl: 600 });
      return n + 1;
    };
    let count;
    try {
      count = await this.storage.transaction(bump);
    } catch {
      count = await bump(this.storage);
    }
    return new Response(String(count), { headers: { "content-type": "text/plain" } });
  }
}

async function rateCount(env, ip) {
  if (!env.RATE || !env.RATE.idFromName) return 0;
  try {
    const stub = env.RATE.get(env.RATE.idFromName(ip));
    const r = await stub.fetch("https://rate.internal/");
    return Number(await r.text()) || 0;
  } catch {
    return 0;
  }
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const base = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, prefer, range, range-unit",
    Vary: "Origin",
  };
  if (!origin) return base;
  if (!ALLOWED_ORIGINS.includes(origin)) return base;
  return { ...base, "Access-Control-Allow-Origin": origin };
}

function json(obj, cors, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
  });
}

/* 站点把账号 key 存在 localStorage，任何 XSS 都能直接取走。零风险的加固：
   外链不带 Referer、只允许同源页面用 iframe 嵌本站（备考/MediaForge 是同源 iframe，不受影响）。 */
function hardenHtml(headers) {
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Content-Security-Policy", "frame-ancestors 'self'");
  return headers;
}

// ---------- 付费改写：扣次数 → 调中转站 → 返回结果 ----------
// 次数是唯一的闸门：额度不够就一步也不跑，AI 的钱不白花。
async function sbRpc(env, name, payload) {
  /* 只用 publishable key：它是 RLS 下的匿名身份，权限边界由数据库授权决定。
     service_role 绝不能出现在这里，否则 /api 代理 + 改写接口会变成绕过 RLS 的后门。 */
  const key = SB_PUBLISHABLE;
  const res = await fetch(SB_URL + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: key, Authorization: "Bearer " + key },
    body: JSON.stringify(payload),
  });
  const txt = await res.text();
  try { return JSON.parse(txt); } catch (e) { return { ok: false, code: "E_RPC", msg: txt.slice(0, 200) }; }
}

/* svc_quota_refund 在数据库里只授权给 service_role（对 anon/authenticated 已 revoke），
   以前用 publishable key 调必然 403，用户遇到 AI 上游失败就会被白扣一次额度。
   service key 只在此函数内使用，且调用方必须已通过 rpc_quota_consume 拿到 token。 */
async function refundQuota(env, token, amount) {
  const key = env.SB_SERVICE_KEY;
  if (!key || !token) return { ok: false, code: "NO_SERVICE_KEY" };
  try {
    const res = await fetch(SB_URL + "/rest/v1/rpc/svc_quota_refund", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: key, Authorization: "Bearer " + key },
      body: JSON.stringify({ p_token: token, p_amount: amount }),
    });
    const txt = await res.text();
    if (!res.ok) return { ok: false, code: "REFUND_HTTP_" + res.status, msg: txt.slice(0, 160) };
    let j = null; try { j = JSON.parse(txt); } catch (e) { j = null; }
    return { ok: !(j && j.ok === false), raw: j };
  } catch (e) {
    return { ok: false, code: "REFUND_NETWORK" };
  }
}

// Use the signed-in user's own account key; no global Worker secret is required.
async function relayModel(env, accountKey) {
  if (env.SITE_RELAY_MODEL) return env.SITE_RELAY_MODEL;
  if (!accountKey) return "";
  const res = await fetch(SB_URL + "/functions/v1/ai-auth/v1/models", {
    headers: { Authorization: "Bearer " + accountKey }
  });
  const j = await res.json().catch(() => null);
  if (j && Array.isArray(j.data) && j.data.length) return j.data[0].id;
  return "";
}

async function relayRewrite(env, prompt, accountKey) {
  if (!accountKey) return { ok: false, code: "NO_ACCOUNT_KEY", msg: "请先登录主站账号，再使用 AI 改写。" };
  const model = await relayModel(env, accountKey);
  if (!model) return { ok: false, code: "NO_MODEL", msg: "当前账号没有可用模型或授权已失效。" };
  const res = await fetch(SB_URL + "/functions/v1/ai-auth/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + accountKey },
    body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], temperature: 0.7 }),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j) return { ok: false, code: "RELAY", msg: "中转站返回 " + res.status };
  const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (!text) return { ok: false, code: "RELAY", msg: "中转站没返回内容" };
  return { ok: true, text: String(text).trim() };
}

async function handleRewrite(request, env, cors) {
  let body;
  try { body = await request.json(); } catch (e) {
    return json({ ok: false, code: "E_BODY", msg: "请求格式不对" }, cors, 400);
  }
  const text = String(body.text || "");
  const token = String(body.token || "");
  const preview = !!body.preview;
  const chars = countChars(text);
  if (!text.trim()) return json({ ok: false, code: "E_EMPTY", msg: "先粘贴要改写的文本" }, cors, 400);
  if (preview && chars > PREVIEW_CHARS) {
    return json({ ok: false, code: "E_LONG", msg: "免费试改最多 300 字" }, cors, 400);
  }
  if (!preview && chars > MAX_CHARS) {
    return json({ ok: false, code: "E_LONG", msg: "一次额度最多改写 6000 字，长文请分段" }, cors, 400);
  }
  // 先扣次数再调 AI；AI 失败会把这次扣的次数退回去
  const r = preview
    ? await sbRpc(env, "rpc_quota_use_free", { p_token: token })
    : await sbRpc(env, "rpc_quota_consume", { p_amount: 1, p_token: token });
  if (!r || !r.ok) {
    return json({ ok: false, code: (r && r.code) || "E_DENIED", msg: (r && r.msg) || "次数不够了" }, cors, 403);
  }
  const out = await relayRewrite(env, buildPrompt(text, body.mode || "dup"), token);
  if (!out.ok) {
    let refunded = false;
    if (!preview) refunded = (await refundQuota(env, token, 1)).ok;
    return json({ ok: false, code: out.code, msg: out.msg, refunded }, cors, 502);
  }
  return json({ ok: true, text: out.text, chars, preview }, cors);
}

const CACHE_EPOCH = "e4";
const YANGMAO_DATA_PATH = "/yangmao/data";

/* 主站账号校验：Bearer key → ai-auth /auth/me，拿到真实 id 才算登录（与 examboost-data 同一套账号） */
async function verifySiteAccount(request) {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) return null;
  try {
    const res = await fetch(SB_URL + "/functions/v1/ai-auth/ai/auth/me", { headers: { Authorization: authorization } });
    if (!res.ok) return null;
    const me = await res.json();
    const id = Number(me && (me.id != null ? me.id : me.user_id));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

/* 羊毛广场数据：GitHub 仓库 data/deals.json（爬虫产出），服务端过滤 risk_flag 与过期条目。
   未登录只返回分类概览（无 title/summary/url），登录解锁完整清单——权限判断在服务端，前端隐藏不算权限。 */
async function proxyYangmaoData(request, env, publicUrl) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD", ...corsHeaders(request) } });
  }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const requestCount = await rateCount(env, ip + ":yangmao-data");
  if (requestCount > 30) {
    return new Response(JSON.stringify({ ok: false, code: "RATE_LIMIT", message: "请求过于频繁，请稍后再试。" }), {
      status: 429, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(request) },
    });
  }
  const cacheKey = new Request(publicUrl.origin + "/yangmao-deals.json?v=" + SITE_HTML_COMMIT + "&e=" + CACHE_EPOCH, { method: "GET" });
  const source = `https://raw.githubusercontent.com/schvinkk/xiaokai-useful-box/${SITE_HTML_COMMIT}/data/deals.json`;
  let text;
  try {
    const loaded = await cachedVerifiedAsset(cacheKey, source, "deals.json");
    text = loaded.body;
  } catch {
    return new Response(JSON.stringify({ ok: false, code: "DEALS_UNAVAILABLE", message: "羊毛数据暂时无法加载，请稍后再试。" }), {
      status: 502, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(request) },
    });
  }
  let payload;
  try { payload = JSON.parse(text); } catch {
    return new Response(JSON.stringify({ ok: false, code: "DEALS_CORRUPT", message: "羊毛数据格式异常。" }), {
      status: 502, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(request) },
    });
  }
  /* 北京时间现在：deadline 是本地时区的 YYYY-MM-DD HH:MM，过期条目不上架；
     只到日期的 deadline 按当天 23:59 算有效；risk_flag 非空的绝不上架 */
  const nowBj = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const live = (Array.isArray(payload.items) ? payload.items : []).filter((i) => {
    if (!i || i.risk_flag) return false;
    if (!i.deadline) return true;
    const dl = String(i.deadline);
    const effective = dl.length <= 10 ? dl + ' 23:59' : dl.slice(0, 16);
    return effective >= nowBj;
  });
  const categories = {};
  const kinds = {};
  for (const i of live) {
    categories[i.category] = (categories[i.category] || 0) + 1;
    kinds[i.kind] = (kinds[i.kind] || 0) + 1;
  }
  const base = {
    ok: true,
    generated_at: payload.generated_at || null,
    live_count: live.length,
    categories,
    kinds,
  };
  const accountId = await verifySiteAccount(request);
  if (!accountId) {
    return new Response(JSON.stringify({
      ...base,
      gated: true,
      hint: "登录小K账号解锁完整清单（邮箱注册即可）。",
    }), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(request) } });
  }
  const items = live.map((i) => ({
    id: i.id, source: i.source, title: i.title, url: i.url, category: i.category, kind: i.kind,
    summary: i.summary, tags: i.tags, published_at: i.published_at, deadline: i.deadline, crawled_at: i.crawled_at,
  }));
  return new Response(JSON.stringify({ ...base, gated: false, items }), {
    status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(request) },
  });
}

const EXAMBOOST_DATA_PREFIX = "/examboost-data";
const EXAMBOOST_APP_PREFIX = "/examboost-app";
const SITE_HTML_COMMIT = "1925cc1";
const EXAMBOOST_APP_COMMIT = "357be0aeddd0a1b8dbe01fe2638cf231332ce81d";
const EXAMBOOST_APP_FILES = new Set([
  "index.html", "manifest.json", "sw.js",
  "static/app.js", "static/style.css",
  "static/icon.svg", "static/icon-192.png", "static/icon-512.png",
  "static/icon-maskable-512.png", "static/icon-maskable.svg",
]);


/* GitHub raw 回源偶发截断（连接中途断开却返回 200），直接流式转发会把半截文件写进缓存。
   统一完整读进内存、按文件类型校验、失败重试，校验通过才允许缓存。 */
async function fetchVerifiedRaw(url, assetPath, attempts = 6) {
  const ext = (assetPath || "").split(".").pop().toLowerCase();
  let lastErr = "upstream unavailable";
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { headers: { Accept: "*/*" }, cache: "no-store" });
      if (!res.ok) { lastErr = "http " + res.status; continue; }
      const expected = Number(res.headers.get("content-length") || 0);
      /* content-length 在 gzip 响应里是压缩后长度，而 fetch 返回的 body 已解压
         （site.webmanifest 实测 400B 头 / 598B 体）。带 content-encoding 就不能比。 */
      const encoded = (res.headers.get("content-encoding") || "identity").toLowerCase();
      const compareLength = encoded === "identity" && expected > 0;
      if (!TEXT_EXTS.has(ext)) {
        const bytes = await res.arrayBuffer();
        if (compareLength && bytes.byteLength !== expected) { lastErr = "truncated binary"; continue; }
        if (!bytes.byteLength) { lastErr = "empty binary"; continue; }
        return bytes;
      }
      /* content-length 是字节数，String.length 是 UTF-16 码元数——中文文件两者永不相等
         （index.html 605354 字节 / 524387 字符）。按字符比会让每个含中文的资源在冷缓存下
         被判成"截断"，重试 6 次后 502。必须按字节比，且只在未压缩时才比。 */
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (compareLength && bytes.byteLength !== expected) {
        lastErr = "truncated (" + bytes.byteLength + "/" + expected + ")";
        await new Promise(r => setTimeout(r, 150));
        continue;
      }
      if (!bytes.byteLength) { lastErr = "empty text"; await new Promise(r => setTimeout(r, 150)); continue; }
      const text = new TextDecoder("utf-8").decode(bytes);
      if (!isCompleteAsset(text, ext)) { lastErr = "incomplete " + ext; await new Promise(r => setTimeout(r, 150)); continue; }
      return text;
    } catch (e) {
      lastErr = String(e && e.message || e);
      await new Promise(r => setTimeout(r, 150));
    }
  }
  throw new Error(lastErr);
}

function isCompleteAsset(text, ext) {
  if (ext === "html") return /<\/html>\s*$/i.test(text);
  if (ext === "json" || ext === "txt" || ext === "webmanifest") {
    try { JSON.parse(text); return true; } catch { return false; }
  }
  if (ext === "js") {
    /* 只做保守校验：压缩库末尾常是 sourceMappingURL 注释，不能用末字符判断；
       完整性主要由 content-length 比对与重试保证。 */
    return text.length > 100 && !/<\/html>\s*$/i.test(text);
  }
  if (ext === "css") {
    let opens = 0, closes = 0;
    for (const ch of text) { if (ch === "{") opens++; else if (ch === "}") closes++; }
    return opens > 0 && opens === closes;
  }
  return text.length > 0;
}

const TEXT_EXTS = new Set(["html", "js", "css", "json", "txt", "svg", "webmanifest"]);


/* GitHub raw 的流式响应在弱网下会截断；GitHub contents API 返回完整 base64，稳定得多。
   优先走 API 取主站 index.html，失败再退回 raw 的带校验重试。 */
async function fetchGitHubFileViaApi(repo, commit, path) {
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${path}?ref=${commit}`;
  const res = await fetch(apiUrl, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "xiaokai-useful-box-worker" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error("github api " + res.status);
  const data = await res.json();
  if (typeof data.content !== "string") throw new Error("github api missing content");
  const bytes = Uint8Array.from(atob(data.content.replace(/\s+/g, "")), c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function cachedVerifiedAsset(cacheKey, url, assetPath, attempts) {
  const cache = caches.default;
  const ext = (assetPath || "").split(".").pop().toLowerCase();
  const cached = await cache.match(cacheKey);
  if (cached) {
    if (!TEXT_EXTS.has(ext)) return { body: cached.body, cached: true };
    const body = await cached.text();
    if (isCompleteAsset(body, ext)) return { body, cached: true };
    await cache.delete(cacheKey);
  }
  const body = await fetchVerifiedRaw(url, assetPath, attempts);
  return { body, cached: false };
}

async function proxyStaticAsset(request, publicUrl) {
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  let assetPath;
  try {
    assetPath = decodeURIComponent(publicUrl.pathname.slice(1));
  } catch {
    return new Response("Bad Request", { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (!assetPath || assetPath.endsWith("/")) assetPath += "index.html";
  const segments = assetPath.split("/");
  if (segments.some((part) => !part || part === "." || part === "..") ||
      assetPath.startsWith(".") || assetPath.startsWith("worker/") ||
      assetPath.startsWith("data/") ||
      assetPath.startsWith("sql/") || assetPath.startsWith("test/") ||
      [".gitignore", "wrangler.toml", "README.md", "SECURITY.md"].includes(assetPath)) {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const cacheKey = new Request(publicUrl.origin + "/" + assetPath + "?v=" + SITE_HTML_COMMIT + "&e=" + CACHE_EPOCH, { method: "GET" });
  const source = "https://raw.githubusercontent.com/schvinkk/xiaokai-useful-box/" +
    SITE_HTML_COMMIT + "/" + assetPath;
  const ext = assetPath.split(".").pop().toLowerCase();
  let loaded;
  try {
    loaded = await cachedVerifiedAsset(cacheKey, source, assetPath);
  } catch {
    return new Response("Static asset temporarily unavailable", {
      status: 502, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" }
    });
  }
  const headers = new Headers();
  const types = {
    html: "text/html; charset=utf-8",
    css: "text/css; charset=utf-8",
    js: "application/javascript; charset=utf-8",
    json: "application/json; charset=utf-8",
    svg: "image/svg+xml",
    webmanifest: "application/manifest+json; charset=utf-8",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    ico: "image/x-icon",
    woff: "font/woff",
    woff2: "font/woff2",
  };
  if (types[ext]) headers.set("Content-Type", types[ext]);
  headers.set("Cache-Control", "no-cache, max-age=0, must-revalidate");
  headers.set("X-Content-Type-Options", "nosniff");
  const response = new Response(loaded.body, { status: 200, headers });
  if (!loaded.cached) await caches.default.put(cacheKey, response.clone());
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

async function proxyMainSiteIndex(request, env, publicUrl) {
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const cacheKey = new Request(publicUrl.origin + "/?v=" + SITE_HTML_COMMIT + "&e=" + CACHE_EPOCH, { method: "GET" });
  const source = `https://raw.githubusercontent.com/schvinkk/xiaokai-useful-box/${SITE_HTML_COMMIT}/index.html`;
  try {
    let body = null, fromCache = false;
    const cached = await caches.default.match(cacheKey);
    if (cached) {
      const text = await cached.text();
      if (isCompleteAsset(text, "html")) { body = text; fromCache = true; }
      else await caches.default.delete(cacheKey);
    }
    if (body === null) {
      try {
        body = await fetchGitHubFileViaApi("schvinkk/xiaokai-useful-box", SITE_HTML_COMMIT, "index.html");
      } catch {
        body = await fetchVerifiedRaw(source, "index.html");
      }
      if (!isCompleteAsset(body, "html")) throw new Error("incomplete index.html");
    }
    const loaded = { body, cached: fromCache };
    const headers = new Headers();
    headers.set("Content-Type", "text/html; charset=utf-8");
    headers.set("Cache-Control", "no-cache, max-age=0, must-revalidate");
    headers.set("X-Content-Type-Options", "nosniff");
    hardenHtml(headers);
    const response = new Response(loaded.body, { status: 200, headers });
    if (!loaded.cached) await caches.default.put(cacheKey, response.clone());
    return request.method === "HEAD"
      ? new Response(null, { status: response.status, headers: response.headers })
      : response;
  } catch {
    return proxyStaticAsset(request, publicUrl);
  }
}

async function proxyExamBoostApp(request, publicUrl) {
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  let assetPath = publicUrl.pathname.slice(EXAMBOOST_APP_PREFIX.length + 1);
  if (!assetPath) assetPath = "index.html";
  if (!EXAMBOOST_APP_FILES.has(assetPath)) {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const cacheKey = new Request(publicUrl.origin + publicUrl.pathname + "?v=" + EXAMBOOST_APP_COMMIT + "&e=" + CACHE_EPOCH, { method: "GET" });
  const upstreamUrl = `https://raw.githubusercontent.com/schvinkk/dsh-examboost-ai/${EXAMBOOST_APP_COMMIT}/app/${assetPath}`;
  let loaded, body;
  try {
    loaded = await cachedVerifiedAsset(cacheKey, upstreamUrl, assetPath);
    body = loaded.body;
  } catch {
    return new Response("ExamBoost app asset unavailable", {
      status: 502, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const headers = new Headers();
  if (assetPath === "index.html") {
    body = loaded.body;
    body = body
      .replaceAll('href="/manifest.json"', 'href="/examboost-app/manifest.json"')
      .replaceAll('href="/static/', 'href="/examboost-app/static/')
      .replaceAll('src="/static/', 'src="/examboost-app/static/')
      .replace('<script src="/examboost-app/static/app.js" data-api-base="">',
        '<script>window.EXAMBOOST_SUPABASE_DATA_ENABLED = true;</script><script src="/examboost-app/static/app.js?v=' + CACHE_EPOCH + '" data-api-base="">');
    /* 上游 index.html 改了写法（属性顺序/引号）会让上面那条精确 replace 静默失效，
       备考的数据层就会悄悄退回本地模式。兜底：注入标记没出现就自己插一段。 */
    if (!body.includes("EXAMBOOST_SUPABASE_DATA_ENABLED")) {
      body = body.includes("</head>")
        ? body.replace("</head>", '<script>window.EXAMBOOST_SUPABASE_DATA_ENABLED = true;</script></head>')
        : '<script>window.EXAMBOOST_SUPABASE_DATA_ENABLED = true;</script>' + body;
    }
    headers.set("Content-Type", "text/html; charset=utf-8");
    headers.set("Cache-Control", "no-cache, max-age=0, must-revalidate");
    hardenHtml(headers);
  } else if (assetPath === "manifest.json") {
    body = loaded.body;
    body = body.replaceAll('"/static/', '"/examboost-app/static/')
      .replace('"start_url": "/"', '"start_url": "/examboost-app/"')
      .replace('"scope": "/"', '"scope": "/examboost-app/"');
    headers.set("Content-Type", "application/manifest+json; charset=utf-8");
    headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400");
  } else if (assetPath.endsWith(".css")) {
    body = loaded.body;
    body = body.replaceAll('url("/static/', 'url("/examboost-app/static/')
      .replaceAll("url('/static/", "url('/examboost-app/static/")
      .replaceAll("url(/static/", "url(/examboost-app/static/");
    headers.set("Content-Type", "text/css; charset=utf-8");
    headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400");
  } else {
    body = loaded.body;
    const staticTypes = { js: "application/javascript; charset=utf-8", png: "image/png", svg: "image/svg+xml", ico: "image/x-icon", json: "application/json; charset=utf-8" };
    headers.set("Content-Type", staticTypes[assetPath.split(".").pop().toLowerCase()] || "application/octet-stream");
    headers.set("Cache-Control", assetPath.endsWith(".js") ? "no-cache, max-age=0, must-revalidate" : "public, max-age=3600, s-maxage=86400");
  }
  headers.set("X-Content-Type-Options", "nosniff");
  const response = new Response(body, { status: 200, headers });
  if (!loaded.cached) await caches.default.put(cacheKey, response.clone());
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

// ExamBoost data API. Preserve the site's existing ai-auth account key; the Edge Function validates it.
async function proxyExamBoostData(request, env, publicUrl) {
  const target = SB_URL + "/functions/v1/examboost-data" + publicUrl.search;
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  headers.delete("host");
  headers.set("apikey", env.SB_PUBLISHABLE || SB_PUBLISHABLE);
  // Intentionally preserve Authorization: Bearer <site account key>.
  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
      redirect: "manual",
    });
    const out = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(corsHeaders(request))) out.set(k, v);
    out.set("Cache-Control", "no-store");
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
  } catch {
    return new Response(JSON.stringify({ error: "EXAMBOOST_UPSTREAM", message: "ExamBoost 数据服务暂时无法连接" }), {
      status: 502,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(request) },
    });
  }
}

const EXAMBOOST_K12_PREFIX = "/examboost-k12";
const EXAMBOOST_K12_FILES = new Set([
  "topics.json", "dependencies.json",
  "questions/math.json", "questions/chinese.json", "questions/english.json",
  "questions/physics.json", "questions/chemistry.json", "questions/biology.json",
  "questions/history.json", "questions/geography.json", "questions/morality.json",
  "questions/politics.json", "questions/science.json", "questions/coding.json",
  "questions/ai_literacy.json",
]);

async function proxyExamBoostK12(request, publicUrl) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { "Allow": "GET, HEAD" } });
  }
  const assetPath = publicUrl.pathname.slice(EXAMBOOST_K12_PREFIX.length + 1);
  if (!EXAMBOOST_K12_FILES.has(assetPath)) {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const cacheKey = new Request(publicUrl.origin + publicUrl.pathname + "?e=" + CACHE_EPOCH, { method: "GET" });
  const upstreamUrl = `https://raw.githubusercontent.com/schvinkk/dsh-examboost-ai/${EXAMBOOST_BANK_COMMIT}/app/data_k12/${assetPath}`;
  let loaded;
  try {
    loaded = await cachedVerifiedAsset(cacheKey, upstreamUrl, assetPath);
  } catch {
    return new Response("K12 data unavailable", { status: 502, headers: { "Cache-Control": "no-store" } });
  }
  const headers = new Headers();
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800");
  headers.set("Access-Control-Allow-Origin", "*");
  const response = new Response(loaded.body, { status: 200, headers });
  if (!loaded.cached) await caches.default.put(cacheKey, response.clone());
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

const EXAMBOOST_BANK_PREFIX = "/examboost-bank";
const EXAMBOOST_BANK_COMMIT = "9f56d09cbd649f7a67fb49c9fffd7f71f74ac38e";
const EXAMBOOST_BANK_FILES = new Set([
  "gongkao_shenlun.json", "gongkao_xingce.json", "kaogong.json",
  "kaoyan_english.json", "other.json", "poetry_recite.json",
]);

async function proxyExamBoostBank(request, publicUrl) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { "Allow": "GET, HEAD" } });
  }
  const filename = publicUrl.pathname.slice(EXAMBOOST_BANK_PREFIX.length + 1);
  if (!EXAMBOOST_BANK_FILES.has(filename)) {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const cacheKey = new Request(publicUrl.origin + publicUrl.pathname + "?e=" + CACHE_EPOCH, { method: "GET" });
  const upstreamUrl = `https://raw.githubusercontent.com/schvinkk/dsh-examboost-ai/${EXAMBOOST_BANK_COMMIT}/app/data_bank/${filename}`;
  let loaded;
  try {
    loaded = await cachedVerifiedAsset(cacheKey, upstreamUrl, filename);
  } catch {
    return new Response("Question bank unavailable", { status: 502, headers: { "Cache-Control": "no-store" } });
  }
  const headers = new Headers();
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800");
  headers.set("Access-Control-Allow-Origin", "*");
  const response = new Response(loaded.body, { status: 200, headers });
  if (!loaded.cached) await caches.default.put(cacheKey, response.clone());
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

const MEDIAFORGE_PREFIX = "/mediaforge";
const MEDIAFORGE_APP_COMMIT = "534b6542be5c33a6a39649067e8a0d305acaef43";
const MEDIAFORGE_STATIC_FILES = new Set(["index.html", "app.js", "style.css"]);

async function serveMediaForgeStatic(request, publicUrl) {
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  let assetPath = publicUrl.pathname.slice(MEDIAFORGE_PREFIX.length);
  if (assetPath === "/" || assetPath === "") assetPath = "/index.html";
  assetPath = assetPath.replace(/^\//, "");
  if (!MEDIAFORGE_STATIC_FILES.has(assetPath)) {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const cacheKey = new Request(publicUrl.origin + MEDIAFORGE_PREFIX + "/" + assetPath + "?e=" + CACHE_EPOCH, { method: "GET" });
  const rawUrl = "https://raw.githubusercontent.com/schvinkk/dsh-mediaforge/" +
    MEDIAFORGE_APP_COMMIT + "/mediaforge/web/" + assetPath;
  let loaded;
  try {
    loaded = await cachedVerifiedAsset(cacheKey, rawUrl, assetPath);
  } catch {
    return new Response("MediaForge frontend asset unavailable", {
      status: 502, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" }
    });
  }
  const headers = new Headers();
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", assetPath === "index.html" ? "no-store" : "public, max-age=3600, s-maxage=86400");
  if (assetPath === "index.html") { headers.set("Content-Type", "text/html; charset=utf-8"); hardenHtml(headers); }
  if (assetPath === "app.js") headers.set("Content-Type", "application/javascript; charset=utf-8");
  if (assetPath === "style.css") headers.set("Content-Type", "text/css; charset=utf-8");
  const response = new Response(loaded.body, { status: 200, headers });
  if (!loaded.cached) await caches.default.put(cacheKey, response.clone());
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

async function proxyMediaForgeApi(request, publicUrl) {
  const suffix = publicUrl.pathname.slice(MEDIAFORGE_PREFIX.length) || "/";
  const edgeUrl = new URL(SB_URL + "/functions/v1/mediaforge-api");
  edgeUrl.searchParams.set("route", suffix);
  for (const [key, value] of publicUrl.searchParams.entries()) edgeUrl.searchParams.append(key, value);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("cookie");
  headers.delete("origin");
  const init = { method: request.method, headers, redirect: "manual" };
  if (!["GET", "HEAD"].includes(request.method)) init.body = request.body;
  try {
    const upstream = await fetch(new Request(edgeUrl.toString(), init));
    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.set("Cache-Control", "no-store");
    responseHeaders.set("X-MediaForge-Backend", "supabase-edge");
    /* 上游 mf_creator_profiles 表无 created_at 列，list() 默认 order 导致 400。
       账号画像为空时返回空对象，避免阻塞整个工作台（根本修复在 dsh-mediaforge 源码）。 */
    if (upstream.status === 500 && suffix === "/api/profile") {
      const text = await upstream.text();
      if (text.includes("mf_creator_profiles_400")) {
        return new Response(JSON.stringify({ profile: {}, has_profile: false }), {
          status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
        });
      }
      return new Response(text, { status: 500, headers: responseHeaders });
    }
    return new Response(upstream.body, {
      status: upstream.status, statusText: upstream.statusText, headers: responseHeaders
    });
  } catch {
    return new Response(JSON.stringify({
      ok: false, code: "MEDIAFORGE_API_UPSTREAM",
      message: "MediaForge 数据接口暂时无法连接。"
    }), {
      status: 502,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
    });
  }
}

async function proxyMediaForge(request, env, publicUrl) {
  const suffix = publicUrl.pathname.slice(MEDIAFORGE_PREFIX.length) || "/";
  if (suffix === "/api" || suffix.startsWith("/api/") || suffix === "/oauth/douyin/callback") {
    return proxyMediaForgeApi(request, publicUrl);
  }
  return serveMediaForgeStatic(request, publicUrl);
}


export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const cors = corsHeaders(request);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (path === "/health") {
      return json({ ok: true, ts: Date.now(), name: "xiaokai-useful-box" }, cors);
    }


    if ((path === "/" || path === "/index.html") && ["GET", "HEAD"].includes(request.method)) {
      return proxyMainSiteIndex(request, env, url);
    }

    if (path === EXAMBOOST_APP_PREFIX) {
      return Response.redirect(new URL(EXAMBOOST_APP_PREFIX + "/", url.origin), 308);
    }
    if (path === EXAMBOOST_APP_PREFIX + "/" || path.startsWith(EXAMBOOST_APP_PREFIX + "/")) {
      return proxyExamBoostApp(request, url);
    }
    if (path === "/examboost-legacy-api" || path.startsWith("/examboost-legacy-api/")) {
      return new Response(JSON.stringify({ error: "legacy_backend_removed", message: "ExamBoost 已切换到 Supabase 数据服务。" }), {
        status: 410,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors },
      });
    }

    if (path === YANGMAO_DATA_PATH) {
      return proxyYangmaoData(request, env, url);
    }

    if (path === EXAMBOOST_DATA_PREFIX || path === EXAMBOOST_DATA_PREFIX + "/") {
      return new Response("Use ?dataset=<dataset> on this endpoint.", {
        status: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8", ...cors },
      });
    }
    if (path === EXAMBOOST_DATA_PREFIX + "/data") {
      return proxyExamBoostData(request, env, url);
    }

    if (path.startsWith(EXAMBOOST_BANK_PREFIX + "/")) {
      return proxyExamBoostBank(request, url);
    }

    if (path.startsWith(EXAMBOOST_K12_PREFIX + "/")) {
      return proxyExamBoostK12(request, url);
    }

    if (path === MEDIAFORGE_PREFIX) {
      return Response.redirect(new URL(MEDIAFORGE_PREFIX + "/", url.origin), 308);
    }
    if (path.startsWith(MEDIAFORGE_PREFIX + "/")) {
      if (path.startsWith(MEDIAFORGE_PREFIX + "/api/") || path === MEDIAFORGE_PREFIX + "/oauth/douyin/callback") {
        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        const isLogin = path === MEDIAFORGE_PREFIX + "/api/auth/login";
        const rateKey = isLogin ? ip + ":mediaforge-login" : ip + ":mediaforge-api";
        const requestCount = await rateCount(env, rateKey);
        const requestLimit = isLogin ? 12 : 300;
        if (requestCount > requestLimit) {
          return new Response(JSON.stringify({
            ok: false,
            code: "RATE_LIMIT",
            message: isLogin ? "登录尝试过于频繁，请稍后再试。" : "请求过于频繁，请稍后再试。"
          }), {
            status: 429,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
          });
        }
      }
      return proxyMediaForge(request, env, url);
    }

    // 付费改写：先扣次数，再调中转站（次数不够直接挡在门外）
    if (path === "/ai/rewrite" && request.method === "POST") {
      return handleRewrite(request, env, cors);
    }

    // AI 中转站：转发到 Supabase Edge Function ai-auth
    if (path.startsWith("/ai/")) {
      const target = SB_URL + "/functions/v1/ai-auth" + path.slice(3) + url.search;
      const headers = new Headers(request.headers);
      headers.delete("cookie");
      try {
        const upstream = await fetch(target, {
          method: request.method,
          headers,
          body: ["GET", "HEAD"].includes(request.method) ? undefined : await request.text(),
          redirect: "manual",
        });
        const out = new Headers(upstream.headers);
        for (const [k, v] of Object.entries(cors)) out.set(k, v);
        return new Response(upstream.body, { status: upstream.status, headers: out });
      } catch (e) {
        return json({ ok: false, error: "AI_UPSTREAM", msg: String(e) }, cors, 502);
      }
    }

    // 数据接口：Worker 自带密钥覆盖客户端 apikey，客户端不需要带 key
    if (path.startsWith("/api/")) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      if ((await rateCount(env, ip)) > RATE_LIMIT) {
        return json({ ok: false, error: "RATE_LIMIT", msg: "请求太频繁，稍后再试" }, cors, 429);
      }
      /* 公开代理只用 publishable key（RLS 生效）。这里永远不读 env.SB_KEY：
         service_role 一旦被放到 /api/*，等于把整库对全网开放。 */
      const key = SB_PUBLISHABLE;
      const rest = SB_URL + path.slice(4) + url.search;
      const headers = new Headers(request.headers);
      headers.set("apikey", key);
      headers.set("Authorization", "Bearer " + key);
      headers.delete("cookie");
      try {
        const upstream = await fetch(rest, {
          method: request.method,
          headers,
          body: ["GET", "HEAD"].includes(request.method) ? undefined : await request.text(),
          redirect: "manual",
        });
        const out = new Headers(upstream.headers);
        for (const [k, v] of Object.entries(cors)) out.set(k, v);
        return new Response(upstream.body, { status: upstream.status, headers: out });
      } catch {
        return json({ ok: false, error: "UPSTREAM", msg: "连不上数据库" }, cors, 502);
      }
    }

    if (path.startsWith("/pay/")) {
      return json(
        { ok: true, msg: "支付回调入口已就位，具体验签逻辑等接入支付机构时再实现", path },
        cors,
      );
    }

    return proxyStaticAsset(request, url);
  },
};
