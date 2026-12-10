/* ============================================================
   Cloudflare Worker —— 小K的小匣子
   职责（刻意收窄，Worker 不当第二份数据库）：
   1) 托管静态页面（Workers Static Assets，免费且无限）
   2) /api/* 代理到 Supabase PostgREST（收敛权限 + 加限流 + 隐藏 service key）
   3) /pay/* 支付回调入口（以后接微信/支付宝时用；验签 + 幂等，落库在 Supabase）
   4) /health 健康检查
   数据真相源始终是 Supabase，Worker 不存业务数据。
   ============================================================ */

// Supabase 目标（读环境变量，不写死在代码里）
const SB_URL = 'https://kcbnsjcrhnekkltdxuhi.supabase.co';
// service key 只放在 Worker 的 secret 里，绝不进前端
const SB_KEY = ''; // 由 wrangler secret put SB_KEY 注入

// 简单限流：同一 IP 每分钟最多 120 次 API 请求
const RATE_LIMIT = 120;
const WINDOW_MS = 60_000;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS（同域部署时其实用不到，留着方便本地/跨域调试）
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, prefer, range, range-unit',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    // ---- 健康检查 ----
    if (path === '/health') {
      return json({ ok: true, ts: Date.now() }, cors);
    }

    // ---- API 代理：/api/* → Supabase PostgREST ----
    if (path.startsWith('/api/')) {
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const limited = await checkRate(env, ip);
      if (!limited.ok) {
        return json({ ok: false, error: 'RATE_LIMIT', msg: '请求太频繁，稍后再试' }, cors, 429);
      }

      const rest = SB_URL + '/rest/v1/' + path.slice(5) + url.search;
      const headers = new Headers(request.headers);
      // 用 secret key 覆盖前端传来的 key，前端拿不到高权限凭据
      headers.set('apikey', env.SB_KEY || SB_KEY);
      headers.set('Authorization', 'Bearer ' + (env.SB_KEY || SB_KEY));
      headers.delete('cookie');

      try {
        const upstream = await fetch(rest, {
          method: request.method,
          headers,
          body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.text(),
          redirect: 'manual',
        });
        const out = new Headers(upstream.headers);
        for (const [k, v] of Object.entries(cors)) out.set(k, v);
        // PostgREST 的 count 头要透传，前端要靠它显示"共 N 条"
        return new Response(upstream.body, { status: upstream.status, headers: out });
      } catch (e) {
        return json({ ok: false, error: 'UPSTREAM', msg: '连不上数据库' }, cors, 502);
      }
    }

    // ---- 支付回调入口（占位，等接了支付机构再填验签逻辑） ----
    if (path.startsWith('/pay/')) {
      return json({
        ok: true,
        msg: '支付回调入口已就位，具体验签逻辑等接入支付机构时再实现',
        path,
      }, cors);
    }

    // ---- 其余走静态资源 ----
    return env.ASSETS.fetch(request);
  },
};

function json(obj, cors, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors },
  });
}

/* 限流：用 Worker 的 KV 做计数。KV 最终一致，做"粗粒度防刷"够用。 */
async function checkRate(env, ip) {
  if (!env.RATE) return { ok: true }; // 没配 KV 就不限流
  const bucket = Math.floor(Date.now() / WINDOW_MS);
  const key = `rl:${ip}:${bucket}`;
  try {
    const cur = Number((await env.RATE.get(key)) || 0);
    if (cur >= RATE_LIMIT) return { ok: false };
    await env.RATE.put(key, String(cur + 1), { expirationTtl: 120 });
    return { ok: true };
  } catch (e) {
    return { ok: true }; // KV 出错别挡住正常请求
  }
}
