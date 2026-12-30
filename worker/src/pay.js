/* ============================================================================
   支付宝 AI 网页应用收款（alipay.trade.page.pay）—— 纯 Worker 实现，无 SDK 依赖
   签名：RSA2 = RSASSA-PKCS1-v1_5 + SHA-256，用 WebCrypto 直接做。

   需要的 Worker 环境变量（Secrets）：
     ALIPAY_APP_ID            应用 AppID
     ALIPAY_APP_PRIVATE_KEY   应用私钥（PKCS#8 或 PKCS#1，PEM 或裸 base64 均可）
     ALIPAY_PUBLIC_KEY        支付宝公钥（SPKI，PEM 或裸 base64）
     ALIPAY_SELLER_ID         可选：收款支付宝 PID，填了就会校验通知里的 seller_id
     ALIPAY_SANDBOX           可选：'1' 用沙箱网关
     ALIPAY_GATEWAY           可选：直接指定网关地址（优先级最高）
     PAY_SECRET               与库里 app_settings.pay_secret 对齐的共享密钥
     PAY_NOTIFY_DISABLED      可选：'1' 下单不带 notify_url（纯主动查单）

   路由：
     POST /pay/create   Bearer 站内账号 key + {plan_code}  → 下单，返回支付链接
     GET  /pay/status   Bearer 站内账号 key + ?out_trade_no= → 主动查单并把结果落库
     GET  /pay/return   支付宝同步回跳（验签 → 主动查单 → 结果页）
     POST /pay/notify   支付宝异步通知（验签 → 校验金额/卖家 → 幂等落库 → success）
     POST /pay/refund   管理密码 + {out_trade_no, refund_amount?} → 退款
     POST /pay/close    管理密码 + {out_trade_no} → 关单
   ========================================================================== */

const ALIPAY_PROD_GATEWAY = "https://openapi.alipay.com/gateway.do";
const ALIPAY_SANDBOX_GATEWAY = "https://openapi-sandbox.dl.alipaydev.com/gateway.do";

function payCfg(env) {
  const appId = String(env.ALIPAY_APP_ID || "").trim();
  const priv = String(env.ALIPAY_APP_PRIVATE_KEY || "").trim();
  const pub = String(env.ALIPAY_PUBLIC_KEY || "").trim();
  const secret = String(env.PAY_SECRET || "").trim();
  if (!appId || !priv || !pub || !secret) return null;
  const sandbox = String(env.ALIPAY_SANDBOX || "") === "1";
  return {
    appId,
    priv,
    pub,
    secret,
    sellerId: String(env.ALIPAY_SELLER_ID || "").trim(),
    gateway: String(env.ALIPAY_GATEWAY || "").trim() || (sandbox ? ALIPAY_SANDBOX_GATEWAY : ALIPAY_PROD_GATEWAY),
    notifyDisabled: String(env.PAY_NOTIFY_DISABLED || "") === "1",
  };
}

/* ---------- base64 / DER ---------- */
function b64ToBytes(b64) {
  const clean = String(b64).replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  const arr = new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s);
}

/* 支付宝 SDK 默认给 PKCS#1 私钥，WebCrypto 只吃 PKCS#8 —— 手工包一层 DER */
function derLen(n) {
  if (n < 0x80) return [n];
  const bytes = [];
  let v = n;
  while (v > 0) { bytes.unshift(v & 0xff); v >>= 8; }
  return [0x80 | bytes.length].concat(bytes);
}

function pkcs1ToPkcs8Bytes(pkcs1) {
  const bytes = pkcs1 instanceof Uint8Array ? pkcs1 : new Uint8Array(pkcs1);
  const algId = new Uint8Array([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
  const octet = new Uint8Array(1 + derLen(bytes.length).length + bytes.length);
  const ol = derLen(bytes.length);
  octet[0] = 0x04;
  octet.set(ol, 1);
  octet.set(bytes, 1 + ol.length);
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const contentLen = version.length + algId.length + octet.length;
  const total = 1 + derLen(contentLen).length + contentLen;
  const out = new Uint8Array(total);
  let p = 0;
  out[p++] = 0x30;
  out.set(derLen(contentLen), p); p += derLen(contentLen).length;
  out.set(version, p); p += version.length;
  out.set(algId, p); p += algId.length;
  out.set(octet, p);
  return out;
}

const RSA_ALG = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

async function importPrivateKey(pem) {
  const der = b64ToBytes(pem);
  try {
    return await crypto.subtle.importKey("pkcs8", der, RSA_ALG, false, ["sign"]);
  } catch (e) {
    return await crypto.subtle.importKey("pkcs8", pkcs1ToPkcs8Bytes(der), RSA_ALG, false, ["sign"]);
  }
}

async function importPublicKey(pem) {
  const der = b64ToBytes(pem);
  return crypto.subtle.importKey("spki", der, RSA_ALG, false, ["verify"]);
}

async function rsaSign(privateKey, content) {
  const data = new TextEncoder().encode(content);
  const sig = await crypto.subtle.sign(RSA_ALG, privateKey, data);
  return bytesToB64(sig);
}

async function rsaVerify(publicKey, content, signB64) {
  try {
    return await crypto.subtle.verify(RSA_ALG, publicKey, b64ToBytes(signB64), new TextEncoder().encode(content));
  } catch (e) {
    return false;
  }
}

/* ---------- 参数 / 时间 ---------- */
function signContent(params, exclude) {
  const ex = exclude || ["sign"];
  return Object.keys(params)
    .filter((k) => ex.indexOf(k) < 0)
    .filter((k) => params[k] !== undefined && params[k] !== null && String(params[k]) !== "")
    .sort()
    .map((k) => k + "=" + params[k])
    .join("&");
}

function queryString(params) {
  return Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && String(params[k]) !== "")
    .map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(String(params[k])))
    .join("&");
}

function bjNow() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + " "
    + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) + ":" + pad(d.getUTCSeconds());
}

async function signedRequestParams(cfg, privateKey, method, biz, extra) {
  const params = {
    app_id: cfg.appId,
    method,
    format: "JSON",
    charset: "utf-8",
    sign_type: "RSA2",
    timestamp: bjNow(),
    version: "1.0",
  };
  if (extra) for (const k of Object.keys(extra)) if (extra[k] !== undefined && extra[k] !== null && extra[k] !== "") params[k] = extra[k];
  params.biz_content = JSON.stringify(biz);
  params.sign = await rsaSign(privateKey, signContent(params, ["sign"]));
  return params;
}

function yuanToCents(s) {
  const t = String(s == null ? "" : s).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const parts = t.split(".");
  const yuan = Number(parts[0]);
  const frac = parts[1] ? Number((parts[1] + "00").slice(0, 2)) : 0;
  if (!Number.isSafeInteger(yuan)) return null;
  return yuan * 100 + frac;
}

function centsToYuan(c) {
  return (c / 100).toFixed(2);
}

/* ---------- 响应解析 + 验签 ---------- */
function extractRawNode(text, key) {
  const marker = '"' + key + '"';
  const mi = text.indexOf(marker);
  if (mi < 0) return null;
  let i = text.indexOf(":", mi + marker.length);
  if (i < 0) return null;
  i++;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== "{") return null;
  let depth = 0, inStr = false, esc = false, start = i;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) return text.slice(start, i + 1); }
  }
  return null;
}

async function alipayCall(cfg, privateKey, publicKey, method, biz, extra) {
  const params = await signedRequestParams(cfg, privateKey, method, biz, extra);
  const resp = await fetch(cfg.gateway + "?" + queryString(params), { method: "GET" });
  const text = await resp.text();
  const nodeKey = method.replace(/\./g, "_") + "_response";
  const raw = extractRawNode(text, nodeKey);
  if (!raw) return { ok: false, code: "E_BAD_RESPONSE", msg: text.slice(0, 200) };
  let node;
  try { node = JSON.parse(raw); } catch (e) { return { ok: false, code: "E_BAD_JSON", msg: raw.slice(0, 200) }; }
  let outer = null;
  try { outer = JSON.parse(text); } catch (e) { outer = null; }
  let verified = false;
  if (outer && outer.sign) verified = await rsaVerify(publicKey, raw, outer.sign);
  if (!verified) return { ok: false, code: "E_BAD_SIGN", msg: "响应验签未通过", node };
  return { ok: true, node, verified: true };
}

function failJson(cors, status, code, msg, extra) {
  return new Response(JSON.stringify(Object.assign({ ok: false, code, msg }, extra || {})), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors },
  });
}

function okJson(cors, obj) {
  return new Response(JSON.stringify(Object.assign({ ok: true }, obj)), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors },
  });
}

/* ---------- 主动查单并把结果落库 ---------- */
async function syncOrder(env, cfg, privateKey, publicKey, outTradeNo, sbRpc) {
  const rpcPay = (e, n, p2) => sbRpc(e, n, p2);
  const fetched = await rpcPay(env, "rpc_order_fetch", { p_secret: cfg.secret, p_out_trade_no: outTradeNo });
  if (!fetched || !fetched.ok) return { ok: false, code: (fetched && fetched.code) || "E_NOT_FOUND" };
  if (fetched.status !== "pending") return { ok: true, order: fetched, synced: false };

  const q = await alipayCall(cfg, privateKey, publicKey, "alipay.trade.query", { out_trade_no: outTradeNo });
  if (!q.ok) return { ok: false, code: q.code, msg: q.msg, order: fetched };
  const node = q.node || {};
  const status = node.trade_status;
  if (node.code !== "10000") {
    // ACQ.TRADE_NOT_EXIST → 用户还没进收银台，订单保持 pending
    return { ok: true, order: fetched, synced: false, trade_status: null, alipay_code: node.code };
  }
  if (status === "TRADE_SUCCESS" || status === "TRADE_FINISHED") {
    const cents = yuanToCents(node.total_amount);
    if (cents === null || cents !== fetched.amount_cents) {
      return { ok: false, code: "E_AMOUNT", msg: "金额不一致，拒绝入账", order: fetched };
    }
    if (cfg.sellerId && node.seller_id && node.seller_id !== cfg.sellerId) {
      return { ok: false, code: "E_SELLER", msg: "收款方不一致", order: fetched };
    }
    const marked = await rpcPay(env, "rpc_order_mark", {
      p_secret: cfg.secret, p_out_trade_no: outTradeNo, p_status: "paid",
      p_trade_no: node.trade_no || null, p_paid_cents: cents, p_notify_id: null,
      p_raw: { via: "query", trade_status: status, total_amount: node.total_amount, trade_no: node.trade_no, gmt_payment: node.send_pay_date || node.gmt_payment || null },
    });
    return { ok: true, order: fetched, synced: true, marked, trade_status: status };
  }
  if (status === "TRADE_CLOSED") {
    await rpcPay(env, "rpc_order_mark", { p_secret: cfg.secret, p_out_trade_no: outTradeNo, p_status: "closed", p_raw: { via: "query", trade_status: status } });
    return { ok: true, order: fetched, synced: true, trade_status: status };
  }
  return { ok: true, order: fetched, synced: false, trade_status: status || null };
}

/* ---------- 结果页 ---------- */
function escHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function resultPage(title, sub, outTradeNo, paid) {
  const back = "/#/me";
  const body = paid
    ? '<div class="ic ok">✓</div><h1>' + escHtml(title) + '</h1><p>' + escHtml(sub) + '</p>'
    : '<div class="ic wait">…</div><h1>' + escHtml(title) + '</h1><p>' + escHtml(sub) + '</p>';
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escHtml(title)} · 小K的小匣子</title>
<style>
  :root{color-scheme:light}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;
    background:linear-gradient(160deg,#f3fbf9 0%,#eef7ff 100%);font:16px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#0f2e2a}
  .card{width:100%;max-width:420px;background:#fff;border-radius:20px;padding:28px 24px;text-align:center;
    box-shadow:0 12px 34px rgba(15,118,110,.14);border:1px solid #e2f3ef}
  .ic{width:56px;height:56px;line-height:56px;border-radius:50%;margin:0 auto 14px;font-size:26px;font-weight:700;color:#fff}
  .ic.ok{background:#0d9488}.ic.wait{background:#f59e0b}
  h1{font-size:20px;margin:0 0 8px}
  p{margin:0 0 10px;color:#4b6360;font-size:14px}
  .no{font-size:12px;color:#8aa09c;word-break:break-all;margin:14px 0 20px}
  a.btn{display:inline-block;padding:12px 22px;border-radius:999px;background:#0f766e;color:#fff;text-decoration:none;font-weight:700;font-size:15px}
</style></head><body>
  <div class="card">${body}
    ${outTradeNo ? '<div class="no">订单号 ' + escHtml(outTradeNo) + '</div>' : ''}
    <a class="btn" href="${back}">返回小K的小匣子</a>
  </div>
</body></html>`;
}

/* ================================ 路由 ================================ */
export function isPayPath(path) {
  return path.startsWith("/pay/");
}

export async function handlePay(request, env, cors, url, deps) {
  const verifySiteAccount = deps.verifySiteAccount;
  const sbRpc = deps.sbRpc;
  const rpcPay = (env, name, payload) => sbRpc(env, name, payload);
  const path = url.pathname;
  if (!isPayPath(path)) return null;

  /* ---------- 同步回跳：不需要登录态，靠验签 ---------- */
  if (path === "/pay/return" && (request.method === "GET" || request.method === "HEAD")) {
    const cfg = payCfg(env);
    const params = {};
    for (const [k, v] of url.searchParams) params[k] = v;
    let signOk = false;
    let outTradeNo = "";
    if (cfg && params.sign) {
      try {
        const publicKey = await importPublicKey(cfg.pub);
        signOk = await rsaVerify(publicKey, signContent(params, ["sign", "sign_type"]), params.sign);
        outTradeNo = String(params.out_trade_no || "");
      } catch (e) { signOk = false; }
    }
    let paid = false, title = "支付结果确认中", sub = "如果你已经付款，结果会稍后同步到账号里，可在「我的」页查看订单。";
    if (signOk && outTradeNo) {
      try {
        const privateKey = await importPrivateKey(cfg.priv);
        const publicKey = await importPublicKey(cfg.pub);
        const synced = await syncOrder(env, cfg, privateKey, publicKey, outTradeNo, sbRpc);
        const st = synced.ok ? (synced.order && synced.order.status) : "";
        if (st === "paid") { paid = true; title = "支付成功"; sub = "会员/板块权益已经到账，回到站内就能用。"; }
        else if (st === "closed") { title = "订单已关闭"; sub = "这笔订单已经关闭，可以回到站内重新下单。"; }
      } catch (e) { /* 保持中性状态 */ }
    } else if (!cfg) {
      title = "支付通道暂未配置"; sub = "请先回到站内，支付渠道正在接入中。";
    }
    const html = resultPage(title, sub, signOk ? outTradeNo : "", paid);
    return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }

  /* ---------- 异步通知：支付宝服务器 POST 表单 ---------- */
  if (path === "/pay/notify" && request.method === "POST") {
    const cfg = payCfg(env);
    const plain = (t) => new Response(t, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    if (!cfg) return plain("fail");
    let params = {};
    try {
      const body = await request.text();
      for (const [k, v] of new URLSearchParams(body)) params[k] = v;
    } catch (e) { return plain("fail"); }
    if (!params.sign) return plain("fail");

    let signOk = false;
    try {
      const publicKey = await importPublicKey(cfg.pub);
      signOk = await rsaVerify(publicKey, signContent(params, ["sign", "sign_type"]), params.sign);
    } catch (e) { signOk = false; }
    if (!signOk) return plain("fail");
    if (String(params.app_id || "") !== cfg.appId) return plain("fail");

    const outTradeNo = String(params.out_trade_no || "");
    if (!outTradeNo) return plain("fail");
    const fetched = await rpcPay(env, "rpc_order_fetch", { p_secret: cfg.secret, p_out_trade_no: outTradeNo });
    if (!fetched || !fetched.ok) return plain("fail");

    const status = String(params.trade_status || "");
    const isRefundOrOther = !!(params.out_biz_no || params.gmt_refund || params.refund_fee);
    if (isRefundOrOther) {
      // 退款/分账等事件：验签通过就回 success，绝不改成已支付
      return plain("success");
    }
    if (status === "TRADE_SUCCESS" || status === "TRADE_FINISHED") {
      const cents = yuanToCents(params.total_amount);
      if (cents === null || cents !== fetched.amount_cents) return plain("fail");
      const sellerId = String(params.seller_id || "");
      const sellerEmail = String(params.seller_email || "");
      if (cfg.sellerId) {
        if (sellerId !== cfg.sellerId) return plain("fail");
      } else if (!sellerId && !sellerEmail) {
        return plain("fail");
      }
      const marked = await rpcPay(env, "rpc_order_mark", {
        p_secret: cfg.secret, p_out_trade_no: outTradeNo, p_status: "paid",
        p_trade_no: params.trade_no || null, p_paid_cents: cents, p_notify_id: params.notify_id || null,
        p_raw: { via: "notify", trade_status: status, total_amount: params.total_amount, trade_no: params.trade_no || null, app_id: params.app_id, seller_id: sellerId || null, gmt_payment: params.gmt_payment || null },
      });
      if (!marked || !marked.ok) {
        if (marked && (marked.code === "E_STATE" || marked.code === "E_NOT_FOUND")) return plain("success");
        return plain("fail");
      }
      return plain("success");
    }
    if (status === "TRADE_CLOSED") {
      await rpcPay(env, "rpc_order_mark", { p_secret: cfg.secret, p_out_trade_no: outTradeNo, p_status: "closed", p_raw: { via: "notify", trade_status: status } });
      return plain("success");
    }
    // WAIT_BUYER_PAY 等：只回 success，不改状态
    return plain("success");
  }

  /* ---------- 下单 ---------- */
  if (path === "/pay/create" && request.method === "POST") {
    const cfg = payCfg(env);
    if (!cfg) return failJson(cors, 503, "PAY_NOT_CONFIGURED", "支付通道还没配置好（缺少支付宝商户参数），先用兑换码吧。");
    let body = {};
    try { body = await request.json(); } catch (e) { return failJson(cors, 400, "E_BAD_BODY", "请求格式不对"); }
    const planCode = String(body.plan_code || "").trim();
    if (!planCode) return failJson(cors, 400, "E_PLAN", "缺少套餐");

    const uid = await verifySiteAccount(request);
    if (!uid) return failJson(cors, 401, "E_AUTH", "请先登录账号");

    const order = await rpcPay(env, "rpc_order_create", {
      p_secret: cfg.secret, p_plan_code: planCode, p_user_id: String(uid), p_channel: "alipay_page",
    });
    if (!order || !order.ok) {
      return failJson(cors, order && order.code === "E_PLAN" ? 400 : 502, (order && order.code) || "E_ORDER",
        (order && order.msg) || "下单失败，稍后再试");
    }

    try {
      const privateKey = await importPrivateKey(cfg.priv);
      const retUrl = url.origin + "/pay/return";
      const extra = { return_url: retUrl };
      if (!cfg.notifyDisabled) extra.notify_url = url.origin + "/pay/notify";
      const params = await signedRequestParams(cfg, privateKey, "alipay.trade.page.pay", {
        out_trade_no: order.out_trade_no,
        total_amount: centsToYuan(order.amount_cents),
        subject: order.subject,
        product_code: "FAST_INSTANT_TRADE_PAY",
      }, extra);
      return okJson(cors, {
        out_trade_no: order.out_trade_no,
        amount_cents: order.amount_cents,
        pay_url: cfg.gateway + "?" + queryString(params),
      });
    } catch (e) {
      return failJson(cors, 500, "E_SIGN", "签名失败：支付宝商户私钥格式不对（" + String(e && e.message ? e.message : e).slice(0, 60) + "）");
    }
  }

  /* ---------- 主动查单 ---------- */
  if (path === "/pay/status" && request.method === "GET") {
    const uid = await verifySiteAccount(request);
    if (!uid) return failJson(cors, 401, "E_AUTH", "请先登录账号");
    const outTradeNo = String(url.searchParams.get("out_trade_no") || "").trim();
    if (!outTradeNo) return failJson(cors, 400, "E_ORDER", "缺少订单号");
    const mine = await rpcPay(env, "rpc_order_get", { p_out_trade_no: outTradeNo, p_user_id: String(uid) });
    if (!mine || !mine.ok) return failJson(cors, 404, "E_NOT_FOUND", "订单不存在");

    let order = mine.order;
    if (order.status === "pending") {
      const cfg = payCfg(env);
      if (cfg) {
        try {
          const privateKey = await importPrivateKey(cfg.priv);
          const publicKey = await importPublicKey(cfg.pub);
          const synced = await syncOrder(env, cfg, privateKey, publicKey, outTradeNo, sbRpc);
          if (synced && synced.order) {
            const again = await rpcPay(env, "rpc_order_get", { p_out_trade_no: outTradeNo, p_user_id: String(uid) });
            if (again && again.ok) order = again.order;
          }
        } catch (e) { /* 查单失败不改变返回结构 */ }
      }
    }
    const ent = await rpcPay(env, "rpc_entitlement_get", { p_user_id: String(uid) });
    return okJson(cors, { order, scopes: (ent && ent.scopes) || [] });
  }

  /* ---------- 管理接口：退款 / 关单 ---------- */
  if ((path === "/pay/refund" || path === "/pay/close") && request.method === "POST") {
    const cfg = payCfg(env);
    if (!cfg) return failJson(cors, 503, "PAY_NOT_CONFIGURED", "支付通道还没配置好");
    let body = {};
    try { body = await request.json(); } catch (e) { return failJson(cors, 400, "E_BAD_BODY", "请求格式不对"); }
    const pw = String(request.headers.get("x-admin-password") || body.password || "");
    if (!pw) return failJson(cors, 401, "E_ADMIN", "需要管理密码");
    const chk = await sbRpc(env, "rpc_admin_check", { p_password: pw });
    if (!chk || !chk.ok) return failJson(cors, 403, "E_ADMIN", "管理密码不对");
    const outTradeNo = String(body.out_trade_no || "").trim();
    if (!outTradeNo) return failJson(cors, 400, "E_ORDER", "缺少订单号");

    const fetched = await rpcPay(env, "rpc_order_fetch", { p_secret: cfg.secret, p_out_trade_no: outTradeNo });
    if (!fetched || !fetched.ok) return failJson(cors, 404, "E_NOT_FOUND", "订单不存在");

    try {
      const privateKey = await importPrivateKey(cfg.priv);
      const publicKey = await importPublicKey(cfg.pub);

      if (path === "/pay/close") {
        if (fetched.status !== "pending") return failJson(cors, 409, "E_STATE", "只有待支付订单可以关闭");
        const r = await alipayCall(cfg, privateKey, publicKey, "alipay.trade.close", { out_trade_no: outTradeNo });
        const node = r.node || {};
        if (!r.ok || (node.code !== "10000" && node.sub_code !== "ACQ.TRADE_STATUS_ERROR")) {
          return failJson(cors, 502, "E_ALIPAY", (node.sub_msg || r.msg || "关单失败"));
        }
        await rpcPay(env, "rpc_order_mark", { p_secret: cfg.secret, p_out_trade_no: outTradeNo, p_status: "closed", p_raw: { via: "close", code: node.code } });
        return okJson(cors, { out_trade_no: outTradeNo, status: "closed" });
      }

      if (fetched.status !== "paid") return failJson(cors, 409, "E_STATE", "只有已支付订单可以退款");
      const paidCents = fetched.paid_amount_cents || fetched.amount_cents;
      let refundCents = paidCents;
      if (body.refund_cents != null) {
        refundCents = Number(body.refund_cents);
        if (!Number.isSafeInteger(refundCents) || refundCents <= 0 || refundCents > paidCents) {
          return failJson(cors, 400, "E_AMOUNT", "退款金额不合法");
        }
      }
      if (refundCents !== paidCents) {
        return failJson(cors, 400, "E_PARTIAL", "当前只支持整单退款（部分退款会让会员权益算不清）");
      }
      const reqNo = outTradeNo + "-R1";
      const r = await alipayCall(cfg, privateKey, publicKey, "alipay.trade.refund", {
        out_trade_no: outTradeNo, refund_amount: centsToYuan(refundCents), out_request_no: reqNo,
      });
      const node = r.node || {};
      if (!r.ok || node.code !== "10000") {
        return failJson(cors, 502, "E_ALIPAY", (node.sub_msg || r.msg || "退款受理失败"));
      }
      if (node.fund_change !== "Y") {
        // fund_change 不是 Y 时，按契约用同一 out_request_no 查退款结果
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const q = await alipayCall(cfg, privateKey, publicKey, "alipay.trade.fastpay.refund.query", {
          out_trade_no: outTradeNo, out_request_no: reqNo,
        });
        const qn = q.node || {};
        if (!q.ok || qn.refund_status !== "REFUND_SUCCESS") {
          return failJson(cors, 502, "E_REFUND_PENDING", "退款受理了但状态还没确认，10 秒后再查一次");
        }
      }
      await rpcPay(env, "rpc_order_mark", { p_secret: cfg.secret, p_out_trade_no: outTradeNo, p_status: "refunded", p_paid_cents: refundCents, p_raw: { via: "refund", fund_change: node.fund_change || null, out_request_no: reqNo } });
      return okJson(cors, { out_trade_no: outTradeNo, status: "refunded", refund_cents: refundCents });
    } catch (e) {
      return failJson(cors, 500, "E_SIGN", "调用支付宝失败：" + String(e && e.message ? e.message : e).slice(0, 80));
    }
  }

  if (path === "/pay/config") {
    const cfg = payCfg(env);
    return okJson(cors, {
      configured: !!cfg,
      sandbox: cfg ? String(env.ALIPAY_SANDBOX || "") === "1" : false,
      notify: cfg ? !cfg.notifyDisabled : false,
      gateway: cfg ? cfg.gateway : null,
    });
  }

  return failJson(cors, 404, "E_NOT_FOUND", "未知的支付接口");
}
