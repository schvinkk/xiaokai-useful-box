# 支付 / 会员（支付宝 AI 网页应用收款）

实现日期：2026-12-29。目标接口固定 `alipay.trade.page.pay`（PC 与手机浏览器同一接口）。

## 一、已经落地的代码

| 位置 | 内容 |
| --- | --- |
| `sql/09_pay.sql` | `price_plan` / `orders` / `user_entitlement` 三张表 + 8 个 RPC + 3 个种子套餐 |
| `worker/src/pay.js` | 纯 WebCrypto 的 RSA2 签名/验签，`alipay.trade.page.pay` / `query` / `refund` / `fastpay.refund.query` / `close`，异步通知处理，同步回跳结果页 |
| `worker/src/index.js` | `/pay/*` 路由交给 `handlePay`；`/yangmao/data` 增加服务端闸门（见第四节） |
| `member.js` | 「我的」页会员/套餐卡：读套餐、下单、回跳后主动查单、最近订单 |
| `yangmao.js` | 4 位码闸门 + 「去我的开通会员」入口 |

### 路由

| 路由 | 方法 | 鉴权 | 作用 |
| --- | --- | --- | --- |
| `/pay/config` | GET | 无 | 只告诉前端通道是否已配置，不泄露任何密钥 |
| `/pay/create` | POST | `Authorization: Bearer <站内账号 api_key>` | 建订单 → 返回签名后的支付链接 |
| `/pay/status?out_trade_no=` | GET | 同上 | 主动 `alipay.trade.query` 并把结果落库（没收到通知也能入账） |
| `/pay/return` | GET | 支付宝回跳，靠验签 | 结果页：验签 → 查单 → 展示「支付成功 / 已关闭 / 确认中」 |
| `/pay/notify` | POST | 支付宝服务器，靠验签 | 表单通知：验签 → app_id / seller_id / 金额校验 → 幂等落库 → 返回 `success` |
| `/pay/refund` | POST | `X-Admin-Password`（走 `rpc_admin_check`） | 整单退款 + 收回权益 |
| `/pay/close` | POST | 同上 | 关闭未支付订单 |

### 幂等与校验（照契约做，不是「先跑通再说」）

- 通知必须 `POST` 表单读取，不按 JSON 解析；验签用「去掉 sign、sign_type 后按 key 排序拼接」的原文。
- 验签失败 → `fail`；`app_id` 不一致 → `fail`；金额和库里 `orders.amount_cents` 不一致 → `fail`；卖方不一致 → `fail`。
- 带 `out_biz_no` / `gmt_refund` / `refund_fee` 的通知一律不算付款成功（退款事件），只回 `success`。
- 只有 `TRADE_SUCCESS` / `TRADE_FINISHED` 才置 `paid`；`TRADE_CLOSED` 置 `closed`；`WAIT_BUYER_PAY` 只回 `success` 不改状态。
- 重复通知：`rpc_order_mark` 看到已是 `paid` 直接返回 `already=true`，权益不重复发（`user_entitlement(order_no, scope)` 唯一索引兜底）。
- 已 `closed` 的订单再收到 `paid` 会被 `E_STATE` 拒绝。
- 退货/退款后 `user_entitlement` 立刻写 `refunded_at` 并把 `end_at` 截到当前时间，闸门立即失效。
- 会员（scope=`all`）一次写 `all` + `yangmao` / `promo` / `paperforge` 四条权益，闸门按 scope 命中即可；同板块还有生效中的权益时到期时间顺延（可叠加）。
- 退款只支持整单：部分退款会把会员天数算不清，宁可不做。`fund_change` 不是 `Y` 时按契约用同一 `out_request_no` 再查一次退款结果。

## 二、Worker 需要配置的环境变量（Secrets）

| 名称 | 说明 |
| --- | --- |
| `ALIPAY_APP_ID` | 支付宝开放平台应用 AppID |
| `ALIPAY_APP_PRIVATE_KEY` | 应用私钥（PKCS#8 或 PKCS#1，PEM 或裸 base64 都认） |
| `ALIPAY_PUBLIC_KEY` | 支付宝公钥（SPKI，PEM 或裸 base64） |
| `ALIPAY_SELLER_ID` | 可选。填了就校验通知里的 `seller_id` |
| `ALIPAY_SANDBOX` | 可选。`1` → 走沙箱网关 `openapi-sandbox.dl.alipaydev.com` |
| `ALIPAY_GATEWAY` | 可选。直接指定网关（优先于上一项） |
| `PAY_NOTIFY_DISABLED` | 可选。`1` → 下单不带 `notify_url`，纯主动查单 |
| `PAY_SECRET` | **已配置**。与库里 `app_settings.pay_secret` 一致，Worker 调写接口用 |

`PAY_SECRET` 已写入 Worker Secret 并与数据库对齐；其余未配置时，`/pay/config` 返回 `configured:false`，
`/pay/create` 返回 503 `PAY_NOT_CONFIGURED`，前端卡片只提示「通道接入中，先用兑换码」，不会假装能付。

### 填真参数（沙箱 / 生产）

```bash
ACC=6023069be3ba8ba904a3782c641ef7f6
for kv in "ALIPAY_APP_ID=2021..." "ALIPAY_APP_PRIVATE_KEY=MIIE..." "ALIPAY_PUBLIC_KEY=MIIBIj..."; do
  k=${kv%%=*}; v=${kv#*=}
  curl -X PUT "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/scripts/xiaokai-useful-box/secrets" \
    -H "Authorization: Bearer $CF_TOKEN" -H "Content-Type: application/json" \
    -d "{\"name\":\"$k\",\"text\":\"$v\",\"type\":\"secret_text\"}"
done
```

沙箱用 `ALIPAY_SANDBOX=1`，并用沙箱买家账号在收银台付款；`return_url` = `https://xiaokai-useful-box.us.ci/pay/return`，
`notify_url` = `https://xiaokai-useful-box.us.ci/pay/notify`（Worker 自动按请求域名生成，不写死）。
生产上线前记得确认 `ALIPAY_SELLER_ID` 与 `ALIPAY_SANDBOX` 都没有留错。

## 三、数据库侧

- 写接口全部要 `p_secret`（`private_.pay_secret_ok`），只有 Worker 持有；前端只能看 `rpc_plan_list` / `rpc_order_get` / `rpc_my_orders` / `rpc_entitlement_get`。
- 三张表都开了 RLS 且没有任何 policy，`anon` / `authenticated` 直接 select 会被拒。
- 改价 / 上下架：`update public.price_plan set price_cents=..., is_active=false where code='...'`。前端每次进「我的」页重新拉套餐。
- 手工送会员（补偿 / 活动）：`insert into public.user_entitlement(user_key, scope, plan_code, source, end_at) values ('<账号id>','all','manual','manual', now() + interval '30 days');`

## 四、顺手补的一个权限漏洞

`/yangmao/data` 之前只校验「有没有登录」，登录后直接请求接口就能拿到全部 435 条福利的标题和链接，
4 位兑换码闸门只是前端遮了一下。现在 Worker 拿到账号后还会调 `rpc_access_status`，
没有 `yangmao` / `all` 权益就只返回分类概览（`gated:true, need:"code"`），前端据此显示 4 位码闸门。
买过会员或核销过兑换码的账号照常拿全量。

## 五、本地自测

`test/pay-selftest.mjs`（`node test/pay-selftest.mjs`，34 项）覆盖：

- 与 `node:crypto` 的 SHA256withRSA 逐字节比对（PKCS#8 / PKCS#1 / PEM 四种私钥输入）
- 验签正反例、`signContent` 排序与空值过滤、金额换算边界
- 响应报文节点提取（带嵌套对象和字符串里的花括号）
- 通知全链路：成功、重放幂等、验签失败、金额不符、app_id 不符、退款事件不置已付、`TRADE_CLOSED`
- 回跳页：带签名（显示订单号）与裸访问（中性页）
- `/pay/create`：未配置 → 503、未登录 → 401、正常 → 支付链接验签通过且带 `notify_url` / `return_url` / `product_code`
- `/pay/refund`：无管理密码 → 401

RPC 侧用 `pay_test.py` 对线上库跑过：下单、secret 错误拒绝、取单、别人的单查不到、标记已付、重复通知幂等、
权益发放、退款收回权益、关单、关单后不能再置已付。测试数据已清理。

## 六、还没做的

1. 支付宝商户参数（沙箱或生产）没填 —— 填上就能走真实下单与通知，代码不用改。
2. 生产 `notify_url` 需要支付宝服务器能公网访问本站 `/pay/notify`（站点已在 Cloudflare 上，公网可达）。
3. 套餐文案和价格是种子数据，按实际要卖的权益改 `price_plan`。
4. PaperForge 的 Python(FastAPI) 后端需要一台能跑 Python 的机器；Worker 上只能反代，`PAPERFORGE_API_BASE` 仍为空，
   `/paperforge-app/api/*` 返回 503 `paperforge_api_unavailable`。
