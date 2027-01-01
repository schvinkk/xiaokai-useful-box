import { buildPrompt, countChars, MAX_CHARS, PREVIEW_CHARS } from './rewrite.js';
import { handlePay } from './pay.js';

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
/* 安全头：站点是单文件大 HTML（内联脚本 + 内联事件），所以 script-src 必须留
   'unsafe-inline'；真正挡路的是"外域脚本一律不许加载"——被注入的第三方脚本仍然
   会被拦下。connect-src 只放行 Supabase 与反向地理接口，防止数据被 exfiltrate 到
   攻击者域名。frame-ancestors 'self' 防点击劫持（别人的站不能把本站在 iframe 里套娃）。 */
const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.supabase.co https://kcbnsjcrhnekkltdxuhi.supabase.co https://api.bigdatacloud.net",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  /* 允许 GitHub Pages 镜像（schvinkk.github.io）用 iframe 嵌本站的 备考/MediaForge 子应用 */
  "frame-ancestors 'self' https://schvinkk.github.io",
].join("; ");

function hardenHtml(headers) {
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Content-Security-Policy", CSP_POLICY);
  /* 不再设 X-Frame-Options：它不支持白名单，会连带挡住镜像的 iframe；点击劫持改由上面的 frame-ancestors 拦 */
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Permissions-Policy", "geolocation=(self), camera=(), microphone=(), payment=(), usb=()");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  if (headers.get("Strict-Transport-Security") == null) {
    headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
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

const CACHE_EPOCH = "e5";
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
  /* 4 位兑换码 / 会员权益是真正的闸门：之前只查登录，登了号直接请求接口就能拿到全量清单。
     现在服务端按 rpc_access_status 判断有没有 yangmao/all 权益，没有就只回分类概览。 */
  const access = await sbRpc(env, "rpc_access_status", { p_token: "", p_user_id: String(accountId) });
  const scopes = (access && Array.isArray(access.scopes)) ? access.scopes : [];
  const allowed = scopes.some((s) => s && (s.scope === "yangmao" || s.scope === "all"));
  if (!allowed) {
    return new Response(JSON.stringify({
      ...base,
      gated: true,
      need: "code",
      hint: "完整清单要一张 4 位兑换码，或者开通会员。",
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
const SITE_HTML_COMMIT = "f2b8153";
const EXAMBOOST_APP_COMMIT = "8abc75361f7ffc6b092a1986cd34231ec66358ff";
const EXAMBOOST_APP_FILES = new Set([
  "index.html", "manifest.json", "sw.js",
  "static/app.js", "static/docx.js", "static/style.css",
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
  const upstreamUrl = `https://raw.githubusercontent.com/schvinkk/kk-ai-examboost/${EXAMBOOST_APP_COMMIT}/app/${assetPath}`;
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
      .replace(/(<script\s+src="\/examboost-app\/static\/app\.js[^"]*"[^>]*>)/,
        '<script>window.EXAMBOOST_SUPABASE_DATA_ENABLED = true;</script>$1');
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
  const upstreamUrl = `https://raw.githubusercontent.com/schvinkk/kk-ai-examboost/${EXAMBOOST_BANK_COMMIT}/app/data_k12/${assetPath}`;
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
const EXAMBOOST_BANK_COMMIT = "8abc75361f7ffc6b092a1986cd34231ec66358ff";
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
  const upstreamUrl = `https://raw.githubusercontent.com/schvinkk/kk-ai-examboost/${EXAMBOOST_BANK_COMMIT}/app/data_bank/${filename}`;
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
const MEDIAFORGE_APP_COMMIT = "9691e548ebdb988ce8279c66b27d2faf923b046d";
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



/* ---------------- 论文查重 · 公开学术源预检（标准版） ----------------
   浏览器只把「检索片段」（每段 ≤500 字，最多 6 段）发过来，这里依次查 OpenAlex（免密钥），
   返回题录 + 摘要，由浏览器再和原文做本地比对。摘要取自公开接口，不落库、不存原文。 */
const ACADEMIC_ENDPOINT = "https://api.openalex.org/works";
const ACADEMIC_MAILTO = "schvinkk@qq.com";

function openAlexAbstract(inv) {
  if (!inv || typeof inv !== "object") return "";
  const pairs = [];
  for (const [word, positions] of Object.entries(inv)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) pairs.push([pos, word]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map((x) => x[1]).join(" ");
}


function publicOrigin(request) {
  try { return new URL(request.url).origin; } catch { return "https://xiaokai-useful-box.us.ci"; }
}

/* OpenAlex 对长中文句子召回很差（整段搜直接 0 条），所以先粗提关键词：
   去标点 → 去高频虚词/套话 → 留前 24 个实义字；不够再退到 12 个字试一次。 */
const ACADEMIC_STOPWORDS = [
  "本文", "本章", "本节", "笔者", "我们", "作者", "研究", "分析", "探讨", "阐述", "介绍",
  "数据", "显示", "表明", "结果", "结论", "认为", "提出", "通过", "以及", "其中", "对于",
  "进行", "可以", "需要", "具有", "相关", "情况", "实际", "使用", "问题", "基于", "采用",
  "方法", "调查", "问卷", "回收", "有效", "样本", "显著", "提升", "提高", "下降", "增长",
  "综上所述", "由此可见", "值得注意", "一方面", "另一方面", "不仅", "而且", "因此", "但是",
  "一个", "以及", "方面", "影响", "作用", "意义", "主要", "不同", "同时", "并且", "如果",
  "的", "了", "和", "与", "在", "是", "对", "中", "为", "以", "及", "等", "有", "被", "把",
  "从", "到", "并", "而", "就", "都", "也", "还", "但", "或", "这", "那", "其", "之", "于",
];

function academicQuery(snippet) {
  let text = String(snippet || "").replace(/[\s\p{P}\p{S}]+/gu, "");
  text = text.replace(/[0-9]+/g, "");
  for (const w of ACADEMIC_STOPWORDS) {
    if (w.length >= 2) text = text.split(w).join(" ");
  }
  /* 英文词保留、中文连续串按 24 字截断 */
  const parts = text.split(/\s+/).filter(Boolean);
  let out = "";
  for (const part of parts) {
    const cjk = /[\u4e00-\u9fff]/.test(part);
    const piece = cjk ? part.slice(0, 24) : part.slice(0, 40);
    out = (out ? out + " " : "") + piece;
    if (out.length >= 24) break;
  }
  return out.trim().slice(0, 48);
}

let ACADEMIC_LAST_STATUS = 0;

async function openAlexSearch(query, env) {
  if (!query || query.length < 4) return [];
  const base = ACADEMIC_ENDPOINT + "?search=" + encodeURIComponent(query) +
    "&per-page=4&select=id,display_name,doi,publication_year,abstract_inverted_index" +
    "&mailto=" + encodeURIComponent(ACADEMIC_MAILTO);
  const KEYED = String(env.OPENALEX_API_KEY || "").trim();
  const UA = { Accept: "application/json", "User-Agent": "xiaokai-useful-box/1.0 (paperforge academic precheck)" };
  let res = await fetch(base + (KEYED ? "&api_key=" + encodeURIComponent(KEYED) : ""), { headers: UA });
  /* key 失效（401）就退回免密钥模式，功能不能因为 key 没激活就断 */
  if (!res.ok && KEYED && res.status === 401) {
    res = await fetch(base, { headers: UA });
  }
  ACADEMIC_LAST_STATUS = res.status;
  if (!res.ok) return [];
  const data = await res.json().catch(() => null);
  const works = (data && data.results) || [];
  return works.map((w) => {
    const doi = String(w.doi || "").replace(/^https?:\/\/doi\.org\//, "");
    return {
      id: "openalex:" + String(w.id || "").split("/").pop(),
      title: String(w.display_name || "").slice(0, 300),
      year: w.publication_year || null,
      doi: doi || null,
      url: doi ? "https://doi.org/" + doi : (w.id || ""),
      abstract: openAlexAbstract(w.abstract_inverted_index).slice(0, 2000),
      source: "openalex",
    };
  });
}

/* OpenAlex 偶尔对数据中心出口限流/抽风：加一层 Crossref 兜底，并把上游状态回传，
   前端才能区分「真没有重复」和「上游没连上」。 */
const CROSSREF_ENDPOINT = "https://api.crossref.org/works";

function stripJats(xml) {
  return String(xml || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

async function crossrefSearch(query) {
  if (!query || query.length < 4) return [];
  const url = CROSSREF_ENDPOINT + "?query.bibliographic=" + encodeURIComponent(query) +
    "&rows=3&select=DOI,title,issued,abstract,container-title" +
    "&mailto=" + encodeURIComponent(ACADEMIC_MAILTO);
  const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "xiaokai-useful-box/1.0 (paperforge academic precheck; mailto:" + ACADEMIC_MAILTO + ")" } });
  if (!res.ok) return [];
  const data = await res.json().catch(() => null);
  const items = (data && data.message && data.message.items) || [];
  return items.map((w) => {
    const title = Array.isArray(w.title) ? w.title[0] : (w.title || "");
    const year = (w.issued && w.issued["date-parts"] && w.issued["date-parts"][0] && w.issued["date-parts"][0][0]) || null;
    return {
      id: "crossref:" + String(w.DOI || title).slice(0, 80),
      title: String(title || "").slice(0, 300),
      year: year || null,
      doi: w.DOI || null,
      url: w.DOI ? "https://doi.org/" + w.DOI : "",
      abstract: stripJats(w.abstract).slice(0, 2000),
      source: "crossref",
    };
  });
}

async function handleAcademicPrecheck(request, env, cors) {
  if (request.method !== "POST") return json({ ok: false, code: "E_METHOD", msg: "POST only" }, cors, 405);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if ((await rateCount(env, ip + ":pf-academic")) > 40) {
    return json({ ok: false, code: "E_RATE", msg: "请求太频繁，歇一会儿再查" }, cors, 429);
  }
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const snippets = (Array.isArray(body.snippets) ? body.snippets : [])
    .map((x) => String(x || "").replace(/\s+/g, " ").trim())
    .filter((x) => x.length >= 20)
    .slice(0, 6)
    .map((x) => x.slice(0, 500));
  if (!snippets.length) return json({ ok: false, code: "E_EMPTY", msg: "没有可检索的片段" }, cors, 400);

  const cache = caches.default;
  const out = new Map();
  let queried = 0;
  const upstream = { openalex: 0, crossref: 0, errors: 0 };
  for (const snip of snippets) {
    /* 缓存键带版本：换了检索策略就涨一位，旧缓存（空结果）自动失效 */
    const cacheKey = new Request(publicOrigin(request) + "/pf-academic-cache?v=3&s=" + encodeURIComponent(snip.slice(0, 120)));
    let rows = null;
    const hit = await cache.match(cacheKey);
    if (hit) rows = await hit.json().catch(() => null);
    if (!rows) {
      try {
        const q1 = academicQuery(snip);
        rows = await openAlexSearch(q1, env);
        if (!rows.length && q1.length > 14) rows = await openAlexSearch(q1.slice(0, 14), env);
        if (!rows.length && q1.length > 9) rows = await openAlexSearch(q1.slice(0, 9), env);
        if (!rows.length) {
          rows = await crossrefSearch(q1);
          upstream.crossref += 1;
        }
        upstream.openalex += 1;
      } catch (e) {
        upstream.errors += 1;
        rows = [];
      }
      try {
        await cache.put(cacheKey, new Response(JSON.stringify(rows), {
          headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" },
        }));
      } catch (e) {}
    }
    queried += 1;
    for (const r of rows || []) {
      if (!out.has(r.id) && out.size < 24) out.set(r.id, r);
    }
  }
  const sources = Array.from(out.values());
  upstream.openalexStatus = ACADEMIC_LAST_STATUS;
  return json({ ok: true, queries: queried, sources, upstream,
    degraded: sources.length === 0 && (upstream.openalex > 0 || upstream.errors > 0) }, cors, 200);
}

/* ================= 中转站 v2.0.0 新版门户（同名同源托管，不改前端代码） =================
   repo: schvinkk/dsh-xiaokai-token-bank，前端在 server/site/。它的 js/config.js 用
   SITE_CONFIG = { BASE: location.origin, PREFIX: "/ai" }，所以放到 /bank/ 下照样走站内 /ai 接口，
   账号用的还是同一个 sk_proxy key，不需要另注册。 */
const BANK_PREFIX = "/bank";
const BANK_COMMIT = "5dfd0287bd6249da6fb5fe5cf40305b1a46a7088";
/* 主站皮肤：只改颜色/圆角/字体，不改结构与逻辑，保证「点进来还像同一个站」。 */
const BANK_SKIN = `<style id="site-skin">
html:root,html[data-theme="dark"]{
  --bg:#0d1418;--bg2:#111b20;--panel:#141f24;--panel-solid:#162126;--panel2:#1a262c;--input:#101a1f;
  --line:rgba(234,244,240,.10);--line2:rgba(234,244,240,.20);--text:#eaf4f0;--muted:#9fb3ac;--faint:#7d918b;
  --brand:#2bc9ab;--brand-ink:#052a25;--brand-soft:rgba(43,201,171,.14);--brand2:#7a5cff;--teal-soft:rgba(43,201,171,.12);
  --yellow:#ffc45c;--ok:#4ade80;--ok-soft:rgba(74,222,128,.14);--warn:#fbbf24;--warn-soft:rgba(251,191,36,.14);
  --err:#fb7185;--err-soft:rgba(251,113,133,.14);--code-bg:#0a1114;--shadow:0 22px 55px rgba(0,0,0,.45);
  --radius:18px;--logo-fg:#052a25;--logo-tile:#2bc9ab;--glow:0 8px 26px rgba(43,201,171,.30);
  --grid-line:transparent;--hero-glow:rgba(43,201,171,.12);
}
html[data-theme="light"]{
  --bg:#f5f9f8;--bg2:#eef5f3;--panel:#ffffff;--panel-solid:#ffffff;--panel2:#f3f8f7;--input:#f7fbfa;
  --line:#e6ede9;--line2:#d3dfd9;--text:#15211d;--muted:#5f7069;--faint:#8a9a92;
  --brand:#0aa88f;--brand-ink:#ffffff;--brand-soft:#e4fbf5;--brand2:#7a5cff;--teal-soft:#e4fbf5;
  --yellow:#f9a825;--ok:#0f9d6a;--ok-soft:#e4fbf5;--warn:#b45309;--warn-soft:#fff7e2;
  --err:#d33a4a;--err-soft:#ffe9f0;--code-bg:#122029;--shadow:0 18px 46px -22px rgba(10,124,108,.30);
  --radius:18px;--logo-fg:#ffffff;--logo-tile:#0aa88f;--glow:0 8px 22px rgba(10,168,143,.30);
  --grid-line:transparent;--hero-glow:rgba(20,199,166,.14);
}
body{font-family:"PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",system-ui,-apple-system,"Segoe UI",sans-serif;--font-display:"PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",system-ui,sans-serif;letter-spacing:.004em}
body::before{background:radial-gradient(900px 460px at 88% -12%,var(--hero-glow),transparent 62%),radial-gradient(700px 380px at 4% 0%,rgba(122,92,255,.10),transparent 60%),var(--bg)!important;background-size:auto!important}
.sidebar{backdrop-filter:blur(14px)}
.nav-item{border-radius:12px;font-weight:700}
.nav-item.active{background:linear-gradient(135deg,rgba(43,201,171,.18),rgba(122,92,255,.14))}
.nav-item.active::before{background:linear-gradient(180deg,#0aa88f,#7a5cff)}
.btn{border-radius:999px;font-weight:800}
.btn.primary{background:linear-gradient(135deg,#14c7a6,#0aa88f 46%,#0a7c6c);color:#fff;border-color:transparent;box-shadow:0 10px 24px -12px rgba(10,168,143,.6)}
.btn.primary:hover{filter:brightness(1.05)}
.card,.panel,[class*="card"]{border-radius:18px}
#bankBackBar{display:flex;align-items:center;gap:10px;padding:10px 16px;background:color-mix(in srgb,var(--panel) 86%,transparent);border-bottom:1px solid var(--line);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);position:sticky;top:0;z-index:60}
#bankBackBar .bb-back{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 12px;border-radius:999px;background:var(--brand-soft);color:var(--brand);font-weight:800;font-size:13px;text-decoration:none}
#bankBackBar .bb-back:hover{background:var(--brand);color:var(--brand-ink);text-decoration:none}
#bankBackBar .bb-tx{font-size:12px;color:var(--faint);font-weight:600}
#bankBackBar{height:44px;box-sizing:border-box}
/* 固定侧栏原本从视口顶部起算，会被返回条盖住 logo，这里整体下移 */
.sidebar{inset:44px auto 0 0}
@media (max-width:900px){#bankBackBar{height:42px;padding:6px 12px}.sidebar{inset:42px auto 0 0}}
/* 去掉上游那套衬线标题，跟上主站的圆润无衬线；品牌词改渐变色 */
.hero h2,h1,h2,h3,.auth-brand h2,.empty-chat b,.brand b{font-family:"PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",system-ui,-apple-system,"Segoe UI",sans-serif!important;letter-spacing:-.012em}
.hero h2 em,.hero h2 strong{font-style:normal;color:transparent!important;background:linear-gradient(100deg,#0aa88f,#14c7a6 38%,#7a5cff 76%,#ff7a3d);-webkit-background-clip:text;background-clip:text;padding:0 .04em}
[data-theme="dark"] .hero h2 em,[data-theme="dark"] .hero h2 strong{background:linear-gradient(100deg,#2bc9ab,#5ee0c6 34%,#a998ff 74%,#ffb27a);-webkit-background-clip:text;background-clip:text}
</style>`;
const BANK_FILES = new Set(["index.html", "css/style.css", "js/app.js", "js/config.js", "favicon.svg"]);

async function serveBank(request, publicUrl) {
  const suffix = publicUrl.pathname.slice(BANK_PREFIX.length) || "/";
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const rel = suffix === "/" || suffix === "/index.html" ? "index.html" : suffix.replace(/^\//, "");
  if (!BANK_FILES.has(rel)) return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });

  /* s1：主站皮肤与 <base> 修补的修订号。上游银行仓库没变时 BANK_COMMIT 不会动，
     这里必须自带修订位，否则边缘缓存会一直吐改造前的 HTML。 */
  const BANK_SKIN_REV = "s2";
  const cacheKey = new Request(publicUrl.origin + BANK_PREFIX + "/" + rel + "?v=" + BANK_COMMIT + "-" + BANK_SKIN_REV, { method: "GET" });
  const cache = caches.default;
  let resp = await cache.match(cacheKey);
  if (!resp) {
    const upstream = "https://raw.githubusercontent.com/schvinkk/dsh-xiaokai-token-bank/" + BANK_COMMIT + "/server/site/" + rel;
    const up = await fetch(upstream);
    if (!up.ok) return new Response("新版门户暂时取不到", { status: 502, headers: { "Cache-Control": "no-store" } });
    let body = await up.text();
    if (rel === "index.html") {
      /* 站内接入：加一条返回小K的小匣子的导航带，并把资源路径补成 /bank/ 前缀 */
      body = body
        .replace(/href="css\//g, 'href="/bank/css/')
        .replace(/src="js\//g, 'src="/bank/js/')
        .replace("<body", '<body data-standalone="1"');
      /* 上游把 <base href="/site/"> 写死了，站内路由会据此把地址栏改成 /site/ ，
         刷新就 404。这里的入口是 /bank/，base 必须跟着换。 */
      body = body.replace(/<base href="\/site\/">/i, '<base href="/bank/">');
      const bar = '<div id="bankBackBar"><a href="/#/home" class="bb-back">‹ 小K的小匣子</a><span class="bb-tx">中转站 · 新版门户</span></div>';
      body = body.replace(/<body([^>]*)>/, "<body$1>" + bar);
      /* 皮肤：把中转站的暖纸/墨绿换成主站同一套青绿多巴胺（只覆盖令牌与少数硬编码），
         不动它的脚本和接口。 */
      body = body.replace(/<\/head>/i, BANK_SKIN + "</head>");
    }
    const ct = rel.endsWith(".css") ? "text/css; charset=utf-8"
      : rel.endsWith(".js") ? "application/javascript; charset=utf-8"
      : rel.endsWith(".svg") ? "image/svg+xml"
      : "text/html; charset=utf-8";
    resp = new Response(body, { headers: { "Content-Type": ct, "Cache-Control": "public, max-age=600", "X-Content-Type-Options": "nosniff" } });
    await cache.put(cacheKey, resp.clone());
  }
  return resp;
}

/* ================= PaperForge 论文查重（web-engine 静态提供 + 旧链接跳转） =================
   主站板块现在是原生的（index.html 的 #v-plagcheck + pf.js），检测在浏览器本地跑：
   引擎脚本从 paperforge 仓库 web-engine/ 按固定 commit 提供，路径 /pf/engine/<file>.js。
   旧的 /paperforge-app/* 只是 iframe 时代的外壳，统一 302 到站内板块，不再 503。 */
const PAPERFORGE_PREFIX = "/paperforge-app";
const PAPERFORGE_ENGINE_PREFIX = "/pf/engine/";
const PAPERFORGE_COMMIT = "34d9cc5061ec7b23f53f328850afb98a26f975f2";
const PAPERFORGE_ENGINE_FILES = new Set(["index.js", "text.js", "similarity.js", "aigc.js", "rewrite.js", "docx.js", "format.js", "preflight.js", "report.js"]);

async function servePaperForgeEngine(request, publicUrl) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" } });
  }
  const file = publicUrl.pathname.slice(PAPERFORGE_ENGINE_PREFIX.length);
  if (!PAPERFORGE_ENGINE_FILES.has(file)) {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const cacheKey = new Request(publicUrl.origin + PAPERFORGE_ENGINE_PREFIX + file + "?v=" + PAPERFORGE_COMMIT + "&e=" + CACHE_EPOCH, { method: "GET" });
  const cache = caches.default;
  let resp = await cache.match(cacheKey);
  if (!resp) {
    const upstream = "https://raw.githubusercontent.com/schvinkk/paperforge/" + PAPERFORGE_COMMIT + "/web-engine/" + file;
    const up = await fetch(upstream);
    if (!up.ok) {
      return new Response(JSON.stringify({ ok: false, code: "engine_unavailable", message: "查重引擎暂时取不到，稍后再试" }), {
        status: 502, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    let body = await up.text();
    /* 兄弟模块的相对 import 补上 commit 版本号：这样浏览器不会拿到旧模块，
       同时让每个文件都能被长缓存（URL 里已经带版本）。 */
    if (file.endsWith(".js")) {
      body = body.replace(/(from\s*["']\.\/[A-Za-z0-9_-]+\.js["'])/g, (m) => m.replace(/\.js(["'])/, ".js?v=" + PAPERFORGE_COMMIT + "$1"));
      body = body.replace(/(import\s*["']\.\/[A-Za-z0-9_-]+\.js["'])/g, (m) => m.replace(/\.js(["'])/, ".js?v=" + PAPERFORGE_COMMIT + "$1"));
    }
    const isEntry = file === "index.js";
    resp = new Response(body, {
      headers: {
        "Content-Type": "text/javascript; charset=utf-8",
        /* 入口文件必须回源校验，否则改了引擎用户要等缓存过期；带版本的子模块可以长缓存 */
        "Cache-Control": isEntry ? "no-cache, max-age=0, must-revalidate" : "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
    await cache.put(cacheKey, resp.clone());
  }
  /* GitHub Pages 镜像会跨域 import 这些模块（公开 JS，不涉隐私），放开跨域读 */
  const out = new Response(resp.body, { status: resp.status, headers: new Headers(resp.headers) });
  out.headers.set("Access-Control-Allow-Origin", "*");
  out.headers.set("Vary", "Origin");
  return out;
}
/* 后端是 Python(FastAPI)，不在 Worker 上跑。部署后把地址填这里（如 https://pf.example.com），
   /paperforge-app/api/* 会原样转到它的 /api/*；留空则前端会收到 503 paperforge_api_unavailable。 */
const PAPERFORGE_API_BASE = "";

function paperforgeAssetPath(sub) {
  if (sub === "" || sub === "/" || sub === "/index.html") return "index.html";
  if (sub === "/assets/styles.css") return "styles.css";
  if (sub.startsWith("/assets/js/")) return "js/" + sub.slice("/assets/js/".length);
  return "";
}

async function proxyPaperForge(request, publicUrl) {
  const sub = publicUrl.pathname.slice(PAPERFORGE_PREFIX.length);
  if (sub === "/api" || sub.startsWith("/api/")) {
    if (!PAPERFORGE_API_BASE) {
      return new Response(JSON.stringify({ detail: "论文查重后端还没部署", code: "paperforge_api_unavailable" }),
        { status: 503, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    const target = PAPERFORGE_API_BASE.replace(/\/$/, "") + sub;
    const headers = new Headers(request.headers);
    headers.delete("host");
    return fetch(target, { method: request.method, headers, body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body });
  }
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const rel = paperforgeAssetPath(sub);
  if (!rel) return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });

  const cacheKey = new Request(publicUrl.origin + publicUrl.pathname + "?v=" + PAPERFORGE_COMMIT + "&e=" + CACHE_EPOCH, { method: "GET" });
  const cache = caches.default;
  let resp = await cache.match(cacheKey);
  if (!resp) {
    const upstream = "https://raw.githubusercontent.com/schvinkk/paperforge/" + PAPERFORGE_COMMIT + "/paperforge/web/" + rel;
    const up = await fetch(upstream);
    if (!up.ok) return new Response("PaperForge asset unavailable", { status: 502, headers: { "Cache-Control": "no-store" } });
    let body = await up.text();
    if (rel === "index.html") {
      body = body
        .replaceAll('href="/assets/styles.css"', 'href="/paperforge-app/assets/styles.css"')
        .replaceAll('src="/assets/js/app.js"', 'src="/paperforge-app/assets/js/app.js"');
    }
    const ct = rel.endsWith(".css") ? "text/css; charset=utf-8"
      : rel.endsWith(".js") ? "text/javascript; charset=utf-8"
      : "text/html; charset=utf-8";
    resp = new Response(body, { headers: { "Content-Type": ct, "Cache-Control": "public, max-age=600" } });
    await cache.put(cacheKey, resp.clone());
  }
  return resp;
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

    // 论文查重 · 公开学术源预检（OpenAlex 题录 + 摘要，浏览器端再比对）
    if (path === "/pf/academic") return handleAcademicPrecheck(request, env, cors);

    // 上游中继：Supabase 函数出口连不到国内域名时，让它把 base 指到这里（/relay/amd、/relay/sensenova）
    if (path.startsWith("/relay/")) return handleUpstreamRelay(request, url, cors);

    // AI 中转站 · 兑换码充值：4 位通用码 → 余额 +3 元（RPC: rpc_proxy_redeem）
    if (path === "/ai/redeem" && request.method === "POST") {
      const auth = request.headers.get("authorization") || "";
      if (!auth.startsWith("Bearer ")) {
        return json({ ok: false, code: "E_AUTH", msg: "请先登录中转站账号" }, cors, 401);
      }
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      if ((await rateCount(env, ip + ":ai-redeem")) > 30) {
        return json({ ok: false, code: "E_RATE", msg: "操作太频繁，稍后再试" }, cors, 429);
      }
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const code = String(body.code || "").replace(/\D/g, "").slice(0, 4);
      if (code.length !== 4) {
        return json({ ok: false, code: "E_FORMAT", msg: "兑换码是 4 位数字" }, cors, 400);
      }
      /* p_token 是 sk_proxy_ Key：数据库优先用它的 sha256 反查账号；
         p_user_id 只作为兜底（哈希口径变了也不会卡住正常用户）。 */
      const uid = String(body.user_id || "").replace(/\D/g, "").slice(0, 20);
      const r = await sbRpc(env, "rpc_proxy_redeem", { p_code: code, p_token: auth.slice(7).trim(), p_user_id: uid });
      return json(r || { ok: false, code: "E_RPC", msg: "充值没成功，稍后再试" }, cors, r && r.ok ? 200 : 400);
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

    // 支付：支付宝 AI 网页应用收款（下单 / 回跳 / 异步通知 / 查单 / 退款 / 关单）
    if (path.startsWith("/pay/")) {
      const payRes = await handlePay(request, env, cors, url, { verifySiteAccount, sbRpc });
      if (payRes) return payRes;
    }

    if (path === BANK_PREFIX || path.startsWith(BANK_PREFIX + "/")) return serveBank(request, url);
    /* 历史链接兼容：旧 base 把地址写成 /site/…，这里同样交给中转站处理 */
    if (path === "/site" || path.startsWith("/site/")) return serveBank(request, url);
    if (path.startsWith(PAPERFORGE_ENGINE_PREFIX)) return servePaperForgeEngine(request, url);
    if (path === PAPERFORGE_PREFIX || path.startsWith(PAPERFORGE_PREFIX + "/")) {
      return Response.redirect(new URL("/#/plagcheck", url.origin), 302);
    }

    return proxyStaticAsset(request, url);
  },
};

/* ---------------- 上游中继 ----------------
   Supabase Edge Function 的出口连不上 developer.amd.com.cn / token.sensenova.cn，
   把 llm_upstream_credentials.base_url 指到 https://本站/relay/<provider>，
   由 Worker 代发请求。只放行白名单里的域名，鉴权头原样透传（不落日志、不存储）。 */
const UPSTREAM_RELAY = {
  amd: "https://developer.amd.com.cn/radeon/api/v1",
  sensenova: "https://token.sensenova.cn/v1",
  bunny: "https://bunnyscholar.cn",
};

async function handleUpstreamRelay(request, publicUrl, cors) {
  const rest = publicUrl.pathname.slice("/relay/".length);
  const idx = rest.indexOf("/");
  const provider = idx < 0 ? rest : rest.slice(0, idx);
  const tail = idx < 0 ? "" : rest.slice(idx);
  const base = UPSTREAM_RELAY[provider];
  if (!base) return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!/^Bearer\s+\S+/i.test(request.headers.get("authorization") || "")) {
    return new Response(JSON.stringify({ error: "missing bearer" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  const headers = new Headers();
  headers.set("Authorization", request.headers.get("authorization"));
  headers.set("Content-Type", request.headers.get("content-type") || "application/json");
  headers.set("Accept", "application/json");
  try {
    const up = await fetch(base + tail + publicUrl.search, {
      method: request.method,
      headers,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : await request.text(),
    });
    const out = new Headers(up.headers);
    for (const [k, v] of Object.entries(cors)) out.set(k, v);
    out.delete("content-encoding");
    return new Response(up.body, { status: up.status, headers: out });
  } catch (e) {
    return new Response(JSON.stringify({ error: "relay_failed", message: String(e).slice(0, 120) }), {
      status: 502, headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
}
