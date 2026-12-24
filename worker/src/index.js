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
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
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

    if (path.endsWith(".html")) {
      const file = new Request(new URL(path + url.search, url.origin), request);
      const hit = await env.ASSETS.fetch(file);
      if (hit.status !== 404) return hit;
    }
    return env.ASSETS.fetch(request);
  },
};
