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

// ---------- 付费改写：扣次数 → 调中转站 → 返回结果 ----------
// 次数是唯一的闸门：额度不够就一步也不跑，AI 的钱不白花。
async function sbRpc(env, name, payload) {
  const key = env.SB_KEY || SB_PUBLISHABLE;
  const res = await fetch(SB_URL + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: key, Authorization: "Bearer " + key },
    body: JSON.stringify(payload),
  });
  const txt = await res.text();
  try { return JSON.parse(txt); } catch (e) { return { ok: false, code: "E_RPC", msg: txt.slice(0, 200) }; }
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
    if (!preview) await sbRpc(env, "svc_quota_refund", { p_token: token, p_amount: 1 });
    return json({ ok: false, code: out.code, msg: out.msg }, cors, 502);
  }
  return json({ ok: true, text: out.text, chars, preview }, cors);
}

const EXAMBOOST_DATA_PREFIX = "/examboost-data";
const EXAMBOOST_APP_PREFIX = "/examboost-app";
const SITE_HTML_COMMIT = "9b9bcca1525ac91f857e8a45320a41b1f9ad9bd2";
const EXAMBOOST_APP_COMMIT = "357be0aeddd0a1b8dbe01fe2638cf231332ce81d";
const EXAMBOOST_APP_FILES = new Set([
  "index.html", "manifest.json", "sw.js",
  "static/app.js", "static/style.css",
  "static/icon.svg", "static/icon-192.png", "static/icon-512.png",
  "static/icon-maskable-512.png", "static/icon-maskable.svg",
]);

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
      assetPath.startsWith("sql/") || assetPath.startsWith("test/") ||
      [".gitignore", "wrangler.toml", "README.md", "SECURITY.md"].includes(assetPath)) {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const cacheKey = new Request(publicUrl.origin + "/" + assetPath + "?v=" + SITE_HTML_COMMIT, { method: "GET" });
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    return request.method === "HEAD"
      ? new Response(null, { status: cached.status, headers: cached.headers })
      : cached;
  }
  const source = "https://raw.githubusercontent.com/schvinkk/xiaokai-useful-box/" +
    SITE_HTML_COMMIT + "/" + assetPath;
  let upstream;
  try {
    upstream = await fetch(source, { headers: { Accept: "*/*" } });
  } catch {
    return new Response("Static asset temporarily unavailable", {
      status: 502, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" }
    });
  }
  if (!upstream.ok) {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const headers = new Headers(upstream.headers);
  const ext = assetPath.split(".").pop().toLowerCase();
  const types = {
    html: "text/html; charset=utf-8",
    css: "text/css; charset=utf-8",
    js: "application/javascript; charset=utf-8",
    json: "application/json; charset=utf-8",
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    ico: "image/x-icon",
    woff: "font/woff",
    woff2: "font/woff2",
  };
  if (types[ext]) headers.set("Content-Type", types[ext]);
  headers.set("Cache-Control", "public, max-age=300, s-maxage=3600");
  headers.set("X-Content-Type-Options", "nosniff");
  const response = new Response(upstream.body, { status: 200, headers });
  await cache.put(cacheKey, response.clone());
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

async function proxyMainSiteIndex(request, env, publicUrl) {
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const cacheKey = new Request(publicUrl.origin + "/?v=" + SITE_HTML_COMMIT, { method: "GET" });
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    return request.method === "HEAD"
      ? new Response(null, { status: cached.status, headers: cached.headers })
      : cached;
  }
  const source = `https://raw.githubusercontent.com/schvinkk/xiaokai-useful-box/${SITE_HTML_COMMIT}/index.html`;
  try {
    const upstream = await fetch(source, { headers: { Accept: "text/html" } });
    if (!upstream.ok) return proxyStaticAsset(request, publicUrl);
    const headers = new Headers(upstream.headers);
    headers.set("Content-Type", "text/html; charset=utf-8");
    headers.set("Cache-Control", "public, max-age=60, s-maxage=300");
    headers.set("X-Content-Type-Options", "nosniff");
    const response = new Response(upstream.body, { status: 200, headers });
    await cache.put(cacheKey, response.clone());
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
  const cacheKey = new Request(publicUrl.origin + publicUrl.pathname + "?v=" + EXAMBOOST_APP_COMMIT, { method: "GET" });
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    return request.method === "HEAD"
      ? new Response(null, { status: cached.status, headers: cached.headers })
      : cached;
  }
  const upstreamUrl = `https://raw.githubusercontent.com/schvinkk/dsh-examboost-ai/${EXAMBOOST_APP_COMMIT}/app/${assetPath}`;
  const upstream = await fetch(upstreamUrl, { headers: { Accept: assetPath.endsWith(".json") ? "application/json" : "*/*" } });
  if (!upstream.ok) {
    return new Response("ExamBoost app asset unavailable", {
      status: 502, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  let body;
  const headers = new Headers(upstream.headers);
  if (assetPath === "index.html") {
    body = await upstream.text();
    body = body
      .replaceAll('href="/manifest.json"', 'href="/examboost-app/manifest.json"')
      .replaceAll('href="/static/', 'href="/examboost-app/static/')
      .replaceAll('src="/static/', 'src="/examboost-app/static/')
      .replace('<script src="/examboost-app/static/app.js" data-api-base="">',
        '<script>window.EXAMBOOST_SUPABASE_DATA_ENABLED = true;</script><script src="/examboost-app/static/app.js" data-api-base="">');
    headers.set("Content-Type", "text/html; charset=utf-8");
    headers.set("Cache-Control", "public, max-age=300, s-maxage=3600");
  } else if (assetPath === "manifest.json") {
    body = await upstream.text();
    body = body.replaceAll('"/static/', '"/examboost-app/static/')
      .replace('"start_url": "/"', '"start_url": "/examboost-app/"')
      .replace('"scope": "/"', '"scope": "/examboost-app/"');
    headers.set("Content-Type", "application/manifest+json; charset=utf-8");
    headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400");
  } else if (assetPath.endsWith(".css")) {
    body = await upstream.text();
    body = body.replaceAll('url("/static/', 'url("/examboost-app/static/')
      .replaceAll("url('/static/", "url('/examboost-app/static/")
      .replaceAll("url(/static/", "url(/examboost-app/static/");
    headers.set("Content-Type", "text/css; charset=utf-8");
    headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400");
  } else {
    body = upstream.body;
    headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400");
  }
  if (typeof body === "string") {
    headers.delete("content-encoding");
    headers.delete("content-length");
    headers.delete("transfer-encoding");
  }
  headers.set("X-Content-Type-Options", "nosniff");
  const response = new Response(body, { status: 200, headers });
  await cache.put(cacheKey, response.clone());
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
  const cacheKey = new Request(publicUrl.origin + publicUrl.pathname, { method: "GET" });
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    return request.method === "HEAD"
      ? new Response(null, { status: cached.status, headers: cached.headers })
      : cached;
  }
  const upstreamUrl = `https://raw.githubusercontent.com/schvinkk/dsh-examboost-ai/${EXAMBOOST_BANK_COMMIT}/app/data_k12/${assetPath}`;
  const upstream = await fetch(upstreamUrl, { headers: { "Accept": "application/json" } });
  if (!upstream.ok) {
    return new Response("K12 data unavailable", { status: 502, headers: { "Cache-Control": "no-store" } });
  }
  const headers = new Headers(upstream.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800");
  headers.set("Access-Control-Allow-Origin", "*");
  const response = new Response(upstream.body, { status: 200, headers });
  await cache.put(cacheKey, response.clone());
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
  const cacheKey = new Request(publicUrl.origin + publicUrl.pathname, { method: "GET" });
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    return request.method === "HEAD"
      ? new Response(null, { status: cached.status, headers: cached.headers })
      : cached;
  }
  const upstreamUrl = `https://raw.githubusercontent.com/schvinkk/dsh-examboost-ai/${EXAMBOOST_BANK_COMMIT}/app/data_bank/${filename}`;
  const upstream = await fetch(upstreamUrl, { headers: { "Accept": "application/json" } });
  if (!upstream.ok) {
    return new Response("Question bank unavailable", { status: 502, headers: { "Cache-Control": "no-store" } });
  }
  const headers = new Headers(upstream.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800");
  headers.set("Access-Control-Allow-Origin", "*");
  const response = new Response(upstream.body, { status: 200, headers });
  await cache.put(cacheKey, response.clone());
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
  const cacheKey = new Request(publicUrl.origin + MEDIAFORGE_PREFIX + "/" + assetPath, { method: "GET" });
  const cached = await caches.default.match(cacheKey);
  if (cached) {
    return request.method === "HEAD"
      ? new Response(null, { status: cached.status, headers: cached.headers })
      : cached;
  }
  const rawUrl = "https://raw.githubusercontent.com/schvinkk/dsh-mediaforge/" +
    MEDIAFORGE_APP_COMMIT + "/mediaforge/web/" + assetPath;
  const upstream = await fetch(rawUrl, { headers: { Accept: "*/*" } });
  if (!upstream.ok) {
    return new Response("MediaForge frontend asset unavailable", {
      status: 502, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" }
    });
  }
  const headers = new Headers(upstream.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", assetPath === "index.html" ? "no-store" : "public, max-age=3600, s-maxage=86400");
  if (assetPath === "index.html") headers.set("Content-Type", "text/html; charset=utf-8");
  if (assetPath === "app.js") headers.set("Content-Type", "application/javascript; charset=utf-8");
  if (assetPath === "style.css") headers.set("Content-Type", "text/css; charset=utf-8");
  const response = new Response(upstream.body, { status: 200, headers });
  await caches.default.put(cacheKey, response.clone());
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
      const key = env.SB_KEY || SB_PUBLISHABLE;
      if (!key) {
        return json({ ok: false, error: "NO_KEY", msg: "服务端还没配好数据库密钥" }, cors, 500);
      }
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
