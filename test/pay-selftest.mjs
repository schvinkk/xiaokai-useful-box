import crypto from "node:crypto";
import fs from "node:fs";

// 1) 把 pay.js 的 export 去掉并额外导出内部函数，方便本地自测
const payPath = new URL("../worker/src/pay.js", import.meta.url);
const src = fs.readFileSync(payPath, "utf8").replace(/^export /gm, "");
const tmpMod = "/tmp/pay_mod.mjs";
fs.writeFileSync(tmpMod, src + `
export { payCfg, importPrivateKey, importPublicKey, rsaSign, rsaVerify, signContent, yuanToCents, centsToYuan, extractRawNode, pkcs1ToPkcs8Bytes };
export default { handlePay };

`);
const mod = await import(tmpMod + "?" + Date.now());

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log("PASS", name); } else { fail++; console.log("FAIL", name, extra === undefined ? "" : extra); } };

// 2) 本地生成一对 RSA 密钥（模拟「应用私钥 / 应用公钥」与「支付宝私钥 / 支付宝公钥」）
const app = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const ali = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (buf) => Buffer.from(buf).toString("base64");
const appPrivPkcs8 = app.privateKey.export({ type: "pkcs8", format: "der" });
const appPrivPkcs1 = app.privateKey.export({ type: "pkcs1", format: "der" });
const appPubSpki = app.publicKey.export({ type: "spki", format: "der" });
const aliPriv = ali.privateKey;
const aliPubSpki = ali.publicKey.export({ type: "spki", format: "der" });

// 3) 签名结果必须与 node:crypto 的 SHA256withRSA 逐字节一致（PKCS#8 / PKCS#1 / PEM 三种输入）
const content = "a=1&b=2&zh=中文&empty=&x=%20abc";
for (const [name, key] of [
  ["pkcs8 base64", b64(appPrivPkcs8)],
  ["pkcs8 PEM", "-----BEGIN PRIVATE KEY-----\n" + b64(appPrivPkcs8).replace(/(.{64})/g, "$1\n") + "\n-----END PRIVATE KEY-----"],
  ["pkcs1 base64", b64(appPrivPkcs1)],
  ["pkcs1 PEM", "-----BEGIN RSA PRIVATE KEY-----\n" + b64(appPrivPkcs1) + "\n-----END RSA PRIVATE KEY-----"],
]) {
  const jwk = await mod.importPrivateKey(key);
  const sig = await mod.rsaSign(jwk, content);
  const expect = crypto.sign("sha256", Buffer.from(content), app.privateKey).toString("base64");
  ok("sign equals node:crypto (" + name + ")", sig === expect);
}

ok("verify ok", await mod.rsaVerify(await mod.importPublicKey(b64(aliPubSpki)), content, crypto.sign("sha256", Buffer.from(content), aliPriv).toString("base64")));
ok("verify tampered false", (await mod.rsaVerify(await mod.importPublicKey(b64(aliPubSpki)), content + "&z=1", crypto.sign("sha256", Buffer.from(content), aliPriv).toString("base64"))) === false);

// 4) signContent 排序/过滤
const sc = mod.signContent({ b: "2", a: "1", sign: "XX", empty: "", nil: null, c: "中文" }, ["sign"]);
ok("signContent sort+filter", sc === "a=1&b=2&c=中文", sc);

// 5) 金额换算
const cases = [["9.90", 990], ["0.01", 1], ["100", 10000], ["9.9", 990], ["1.234", null], ["abc", null], ["0", 0]];
for (const [yuan, cents] of cases) ok("yuanToCents " + yuan, mod.yuanToCents(yuan) === cents, mod.yuanToCents(yuan));
ok("centsToYuan", mod.centsToYuan(990) === "9.90" && mod.centsToYuan(1) === "0.01");

// 6) 响应节点提取（带嵌套、字符串里的花括号）
const sample = '{ "alipay_trade_query_response":{"code":"10000","msg":"Success","trade_status":"TRADE_SUCCESS","detail":{"a":"}"},"note":"\\"q\\" {x}"},"sign":"SIG==" }';
ok("extractRawNode", mod.extractRawNode(sample, "alipay_trade_query_response") === '{"code":"10000","msg":"Success","trade_status":"TRADE_SUCCESS","detail":{"a":"}"},"note":"\\"q\\" {x}"}', mod.extractRawNode(sample, "alipay_trade_query_response"));

// 7) 通知全链路（mock sbRpc）
const env = {
  ALIPAY_APP_ID: "2021000000000001",
  ALIPAY_APP_PRIVATE_KEY: b64(appPrivPkcs1),
  ALIPAY_PUBLIC_KEY: b64(aliPubSpki),
  ALIPAY_SELLER_ID: "2088000000000001",
  PAY_SECRET: "s3cret",
};
const cfg = mod.payCfg(env);
ok("payCfg ok", !!cfg && cfg.gateway === "https://openapi.alipay.com/gateway.do");

const db = { order: { ok: true, out_trade_no: "K1", amount_cents: 990, status: "pending", subject: "会员月卡" }, marks: [] };
const deps = {
  verifySiteAccount: async () => 12345,
  sbRpc: async (_env, name, payload) => {
    if (name === "rpc_order_fetch") return db.order;
    if (name === "rpc_order_mark") {
      if (db.order.status === "paid" && payload.p_status === "paid") return { ok: true, already: true, status: "paid" };
      if (db.order.status !== "pending" && payload.p_status === "paid") return { ok: false, code: "E_STATE" };
      db.marks.push(payload);
      db.order.status = payload.p_status === "paid" ? "paid" : db.order.status;
      return { ok: true, status: payload.p_status };
    }
    if (name === "rpc_order_create") return { ok: true, out_trade_no: "K1", amount_cents: 990, subject: "会员月卡", total_amount: "9.90" };
    if (name === "rpc_order_get") return { ok: true, order: { out_trade_no: "K1", status: db.order.status, amount_cents: 990 } };
    if (name === "rpc_entitlement_get") return { ok: true, scopes: [] };
    if (name === "rpc_admin_check") return { ok: payload.p_password === "adminpw" };
    return { ok: false, code: "E_MOCK" };
  },
};

function notifyBody(over) {
  const p = Object.assign({
    notify_type: "trade_status_sync", notify_id: "N1", sign_type: "RSA2", trade_no: "2026TRADE1",
    app_id: env.ALIPAY_APP_ID, out_trade_no: "K1", trade_status: "TRADE_SUCCESS",
    total_amount: "9.90", seller_id: "2088000000000001", charset: "utf-8",
  }, over || {});
  const sign = crypto.sign("sha256", Buffer.from(mod.signContent(p, ["sign", "sign_type"])), aliPriv).toString("base64");
  return new URLSearchParams(Object.assign({}, p, { sign })).toString();
}

const call = (path, method, body, headers) => mod.default.handlePay(new Request("https://xiaokai-useful-box.us.ci" + path, { method, body, headers }), env, {}, new URL("https://xiaokai-useful-box.us.ci" + path), deps);

// 7.1 正常通知 → success，且金额正确
let r = await call("/pay/notify", "POST", notifyBody(), { "content-type": "application/x-www-form-urlencoded" });
let t = await r.text();
ok("notify ok → success", t === "success", t);
ok("notify marked 990", db.marks.length === 1 && db.marks[0].p_paid_cents === 990, JSON.stringify(db.marks));

// 7.2 重放同一通知 → 仍然 success（幂等）
r = await call("/pay/notify", "POST", notifyBody(), { "content-type": "application/x-www-form-urlencoded" });
t = await r.text();
ok("notify replay → success", t === "success", t);
ok("notify replay no double grant", db.marks.length === 1, db.marks.length);

// 7.3 验签失败
r = await call("/pay/notify", "POST", notifyBody().replace(/sign=[^&]+/, "sign=AAAA"), { "content-type": "application/x-www-form-urlencoded" });
t = await r.text();
ok("notify bad sign → fail", t === "fail", t);

// 7.4 金额不一致
db.order.status = "pending"; db.marks.length = 0;
r = await call("/pay/notify", "POST", notifyBody({ total_amount: "0.01" }), { "content-type": "application/x-www-form-urlencoded" });
t = await r.text();
ok("notify amount mismatch → fail", t === "fail" && db.marks.length === 0, t + " marks=" + db.marks.length);

// 7.5 app_id 不一致
r = await call("/pay/notify", "POST", notifyBody({ app_id: "2021000000009999" }), { "content-type": "application/x-www-form-urlencoded" });
t = await r.text();
ok("notify app_id mismatch → fail", t === "fail", t);

// 7.6 退款类通知不能改成已支付
db.order.status = "paid"; db.marks.length = 0;
r = await call("/pay/notify", "POST", notifyBody({ trade_status: "TRADE_SUCCESS", out_biz_no: "R1", gmt_refund: "2026-12-29 10:00:00", refund_fee: "9.90" }), { "content-type": "application/x-www-form-urlencoded" });
t = await r.text();
ok("notify refund event → success but no paid mark", t === "success" && db.marks.length === 0, t + " marks=" + db.marks.length);

// 7.7 通知走 TRADE_CLOSED
db.order.status = "pending"; db.marks.length = 0;
r = await call("/pay/notify", "POST", notifyBody({ trade_status: "TRADE_CLOSED" }), { "content-type": "application/x-www-form-urlencoded" });
t = await r.text();
ok("notify closed → success + closed mark", t === "success" && db.marks.length === 1 && db.marks[0].p_status === "closed", t + JSON.stringify(db.marks));

// 8) 同步回跳：验签通过 → 页面 200 且含订单号；无签名 → 中性页 200
const retParams = { out_trade_no: "K1", trade_no: "2026TRADE1", total_amount: "9.90", app_id: env.ALIPAY_APP_ID, seller_id: "2088000000000001", trade_status: "TRADE_SUCCESS", charset: "utf-8" };
const retSign = crypto.sign("sha256", Buffer.from(mod.signContent(retParams, ["sign", "sign_type"])), aliPriv).toString("base64");
let pr = await call("/pay/return?" + new URLSearchParams(Object.assign({}, retParams, { sign_type: "RSA2", sign: retSign })).toString(), "GET");
let pt = await pr.text();
ok("return page 200 + order no", pr.status === 200 && pt.includes("K1") && pt.includes("返回小K的小匣子"), pr.status);
let pr2 = await call("/pay/return", "GET");
let pt2 = await pr2.text();
ok("return bare page 200 neutral", pr2.status === 200 && !pt2.includes("K1"), pr2.status);

// 9) 配置缺失时 /pay/create 返回 503 PAY_NOT_CONFIGURED
const emptyEnv = {};
const callNoCfg = (path, method, body) => mod.default.handlePay(new Request("https://xiaokai-useful-box.us.ci" + path, { method, body, headers: { "content-type": "application/json" } }), emptyEnv, {}, new URL("https://xiaokai-useful-box.us.ci" + path), deps);
let cr = await callNoCfg("/pay/create", "POST", JSON.stringify({ plan_code: "vip_month" }));
let cj = await cr.json();
ok("create without config → 503", cr.status === 503 && cj.code === "PAY_NOT_CONFIGURED", cr.status + " " + JSON.stringify(cj));

// 10) 下单成功路径（模拟网关不存在也要能签名出 pay_url）
let cr2 = await call("/pay/create", "POST", JSON.stringify({ plan_code: "vip_month" }), { "content-type": "application/json", authorization: "Bearer k" });
let cj2 = await cr2.json();
ok("create ok → pay_url signed", cr2.status === 200 && cj2.ok && cj2.pay_url.includes("openapi.alipay.com/gateway.do?") && cj2.pay_url.includes("sign="), JSON.stringify(cj2).slice(0, 200));
const payUrl = new URL(cj2.pay_url);
const uri = Object.fromEntries(payUrl.searchParams);
const verifySig = crypto.verify("sha256", Buffer.from(mod.signContent(uri, ["sign"])), app.publicKey, Buffer.from(uri.sign, "base64"));
ok("pay_url signature verifies && has notify/return/product_code", verifySig && JSON.parse(uri.biz_content).product_code === "FAST_INSTANT_TRADE_PAY" && uri.notify_url.endsWith("/pay/notify") && uri.return_url.endsWith("/pay/return") && JSON.parse(uri.biz_content).total_amount === "9.90", JSON.stringify(uri).slice(0, 300));

// 11) 未登录下单 → 401
const depsAnon = { verifySiteAccount: async () => null, sbRpc: deps.sbRpc };
let cr3 = await mod.default.handlePay(new Request("https://xiaokai-useful-box.us.ci/pay/create", { method: "POST", body: JSON.stringify({ plan_code: "vip_month" }), headers: { "content-type": "application/json" } }), env, {}, new URL("https://xiaokai-useful-box.us.ci/pay/create"), depsAnon);
ok("create without login → 401", cr3.status === 401, cr3.status);

// 12) 退款要管理密码
db.order.status = "paid";
let rr = await call("/pay/refund", "POST", JSON.stringify({ out_trade_no: "K1" }), { "content-type": "application/json" });
ok("refund without admin pw → 401", rr.status === 401, rr.status);
let rr2 = await call("/pay/refund", "POST", JSON.stringify({ out_trade_no: "K1" }), { "content-type": "application/json", "x-admin-password": "adminpw" });
let rj2 = await rr2.json();
ok("refund with admin pw reaches alipay (网络层失败但不是权限/金额错)", rr2.status === 500 || rr2.status === 502, rr2.status + " " + JSON.stringify(rj2).slice(0, 120));

console.log("\nRESULT pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
