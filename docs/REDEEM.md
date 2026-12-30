# 兑换码规则（全站统一，2026-12-29 起）

> 一句话：**码是通用的，一张只能用一次，用在哪就归哪个板块。**

## 数据

- 码池：`public.access_code`（4 位数字），小程序发码，网站核销。
- 新增列 `amount numeric`：只在「AI 中转站充值」时作为面额使用（默认 3 元，单张上限 100 元）。
- `scope` 的语义已经变了：**没用过的码，scope 只是入库标签，不参与判断；用掉之后 `scope` 记录「花在哪了」**。

## 两条核销通道

| 通道 | RPC | 效果 | 状态变化 |
| --- | --- | --- | --- |
| 板块解锁 | `rpc_access_redeem(code, token, uid, scope)` | 该板块 7 天有效（`valid_until = now() + 7d`） | `status='used'`，`scope` 改写成实际板块 |
| 中转站充值 | `rpc_proxy_redeem(code, token, uid)` | `llm_users.balance += amount`（默认 3 元） | `status='used'`，`scope='proxy'`，`valid_until=now()`（不占「生效中」名单） |

两条通道都：
- 只接受 `status in ('unused','issued')` 的码；已用 → `E_USED`「这个码已经在别的板块用过了，一张码只能用一次」；已作废 → `E_REVOKED`。
- 用 `select ... for update` 锁行，一码只可能成功一次。
- 板块解锁还有「同一账号同一板块只留一张生效中的码」（`E_ACCOUNT_ACTIVE`）。

## 防爆破

4 位码只有 1 万种组合，所以：
- `proxy_redeem_log` 记每次尝试（只存码的后两位），单账号近 1 小时失败 10 次 → `E_RATE`；
- Worker `/ai/redeem` 再按 IP 限流（30 次/窗口，Durable Object 计数器）。

## 前端入口

| 位置 | 文件 | 行为 |
| --- | --- | --- |
| 「我的」页兑换码卡 | `redeem.js` | 4 位数字码：选板块（羊毛广场 7 天 / AI 中转站 3 元）→ 对应 RPC；8 位字母数字码（`ABCD-2345`）→ 仍是改写次数码（`rpc_redeem_apply`），不用选板块 |
| 羊毛广场闸门 | `yangmao.js` | 4 位码直接解 `scope='yangmao'` |
| AI 中转站总览 | `llmproxy.js` + `#llmTopupCard` | 4 位码 → `POST /ai/redeem`（Worker）→ `rpc_proxy_redeem`，成功后刷新余额 |

`/ai/redeem` 的鉴权：`Authorization: Bearer sk_proxy_...`。数据库先用 `sha256(key) = llm_api_keys.key_hash` 反查账号（与 `private_.pf_actor` 同一口径，已核对 ai-auth 的哈希实现：`SHA-256` 的 lowercase hex），请求里带的 `user_id` 只作为兜底。

## 发码

```sql
select * from public.svc_proxy_code_gen(300, 3.00);   -- 只给 service_role，网站侧拿不到
select * from public.v_proxy_code_stats;              -- 运营视图
```

库存按运营需要自行发放；统计见 `v_proxy_code_stats`（数量不在文档里写死）。

## 运营注意

- 因为码通用，`scope` 字段别再拿来做「这张码只能用在 X」的判断（旧代码已全部移除）。
- 若以后要做「只能用于某板块」的定向码，需要新增列（例如 `only_for`）而不是复用 `scope`。
