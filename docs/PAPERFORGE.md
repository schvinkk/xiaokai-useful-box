# 论文查重板块（PaperForge Web Engine）

> 状态：已上线。板块路由 `#/plagcheck`，前端脚本 `pf.js`，引擎来自 `schvinkk/paperforge` 仓库 `web-engine/`。

## 为什么是现在这个形态

1.0 版本用 iframe 嵌 `/paperforge-app/`，但 PaperForge 的后端是 Python(FastAPI)，本站只有 Cloudflare Worker，`PAPERFORGE_API_BASE` 一直是空的，板块实际返回 503，属于「框还在、东西不能用」。
另一方面，用户要的是**站内一个板块**（不要框式嵌入）、**同一套账号**（不另注册）。

所以这一版把三条链路按最省的路径重建了：

| 能力 | 跑在哪 | 说明 |
| --- | --- | --- |
| 文本解析（.docx / .txt / .md） | 浏览器 | `web-engine/docx.js`，ZIP + `DecompressionStream('deflate-raw')`，含压缩炸弹防护 |
| 自建库互查 / 横向互查 | 浏览器 | `web-engine/similarity.js`，k=13 字符 n-gram 指纹 + 区间合并（与 Python 版同算法） |
| AIGC 疑似度预检 | 浏览器 | `web-engine/aigc.js`，启发式 2.0 九类信号（与 Python 版同口径） |
| 辅助改写 | 浏览器 | `web-engine/rewrite.js`，light / balanced / deep，保护引用、数字、英文术语 |
| 报告导出 | 浏览器 | HTML / Markdown / Word(.docx) / JSON |
| 自建库、检测记录 | Supabase（站内账号） | `rpc_pf_*`，只存规范化正文与摘要 + 片段，不存原文全文 |

好处：原文不上传（隐私口径与 PaperForge 一致）、没有 Python 后端要养、没有第二套账号。

## 路由与文件

| 路径 | 谁来服务 | 说明 |
| --- | --- | --- |
| `/pf/engine/<file>.js` | Worker | 从 `schvinkk/paperforge` **固定 commit** 的 `web-engine/` 取（白名单 6 个文件），带 cache API 缓存 |
| `/pf.js` | Worker 静态代理 | 板块前端（懒加载，`index.html` 里 `loadScriptOnce('pf.js?v=2')`） |
| `/paperforge-app/*` | Worker | 302 → `/#/plagcheck`（iframe 时代的旧链接，不再 503） |

Worker 常量（`worker/src/index.js`）：

```js
const PAPERFORGE_COMMIT = "517d149fb37ccf52feff04fdac1e5c42f1948f81"; // paperforge 仓库 commit
const PAPERFORGE_ENGINE_FILES = new Set(["index.js", "text.js", "similarity.js", "aigc.js", "rewrite.js", "docx.js"]);
```

更新引擎的步骤：改 `schvinkk/paperforge` 的 `web-engine/` → 取新 commit SHA → 改 `PAPERFORGE_COMMIT` → 重新构建并部署 Worker（`worker/build.py` + 部署脚本）。

## 数据库（sql/10_paperforge.sql）

- `pf_doc`：自建库文档（规范化正文 `norm_text`、字数、内容哈希去重、创建时间），每账号 30 篇 / 总容量约 300 万有效字符。
- `pf_report`：检测记录（kind / 标题 / 字数 / 相似度 / AIGC 分 / 摘要 / 片段 payload），每账号 200 条，超出自动清最旧 50 条。
- 两张表都 `revoke all ... from anon, authenticated`，只能经 RPC 访问。
- 身份解析 `private_.pf_actor(p_token, p_user_id)`：`sk_proxy_` 开头的 key 先用 `sha256(key) = llm_api_keys.key_hash` 反查账号（更可靠），查不到时回落到站内既有的 `private_.actor_of` 口径。

RPC（`grant execute to anon, authenticated`）：

| RPC | 用途 |
| --- | --- |
| `rpc_pf_library_list(p_token, p_user_id, p_full)` | 列表；`p_full=true` 时带 `normText`（比对要用） |
| `rpc_pf_library_add(p_token, p_user_id, p_title, p_norm_text, p_char_count, p_word_count, p_filename, p_source_format)` | 入库，内容哈希去重，超限返回 `E_LIMIT` |
| `rpc_pf_library_del(p_token, p_user_id, p_id)` | 删除 |
| `rpc_pf_report_add(p_token, p_user_id, p_kind, p_title, p_doc_chars, p_word_count, p_similarity, p_aigc_score, p_summary, p_payload)` | 保存检测记录 |
| `rpc_pf_report_list(p_token, p_user_id, p_limit)` | 记录列表（不带 payload） |
| `rpc_pf_report_get(p_token, p_user_id, p_id)` | 记录详情（还原成一份报告） |
| `rpc_pf_report_del(p_token, p_user_id, p_id)` | 删除记录 |

## 前端结构（`pf.js`）

- 四个页签：**检测 / 自建库 / 改写 / 记录**。
- 未登录也能检测（纯本地），自建库与记录需要登录小K账号，登录入口用站内弹窗 `#dlgAcct`。
- 检测结果：相似度 / 命中字数 / 引用率估算；命中片段逐句高亮（`<mark>`）；AIGC 九类信号条形 + 高风险段落 + 修改建议；可保存为记录或导出四种格式。
- 多文件（≥2）自动走横向互查，输出相似文档对与每篇最高相似度。
- 类名统一 `pfx-` 前缀：站内「我的」资料区已经占了 `.pf-row` / `.pf-acts`，撞名会让资料卡样式串掉。

## 免责与合规口径（页面已写明）

- 自建库只比对用户自己入库的文档，公开学术库、学校官方系统不在范围内，不接入知网。
- AIGC 分值是本地文本特征估算，不等同于任何第三方检测结论。
- 不承诺「保证通过查重 / 降低 AI 率」；报告是提交前自查参考。

## 本地验证

```bash
node --test schvinkk/paperforge/web-engine/test/engine.test.mjs   # 17 项引擎测试
node --check pf.js                                               # 前端语法
node --check worker/src/index.js                                 # Worker 语法
```

联调页在 `/var/minis/workspace/pftest/index.html`（真实 `pf.js` + 真实引擎，模拟账号与 RPC），可离线验证检测 / 自建库 / 结论导出 / 改写四条流程。

## 已知边界

- 不支持 PDF（浏览器端 PDF 文本提取质量差）：上传 `.docx` / `.txt` / `.md` 或直接粘贴。
- 单文件检测一次最长 200 万字、30MB；自建库单篇 ≤40 万有效字符。
- 横向互查只在本次内存里跑，不入库。

---

## 版本分层与计费（2026-12-29，第二阶段接入）

按 `paperforge/docs/TIERS.md` 的模型落到站内：

| | 标准版（live） | 高级版（预约中） |
| --- | --- | --- |
| 查重 | 公开学术源（Worker `/pf/academic` → OpenAlex 题录+摘要，浏览器本地比对） | PaperPass 全库（未开卖） |
| AIGC | 本地启发式 2.0 | 朱雀（未开卖） |
| 改写 | 本地规则 | BunnyScholar（未开卖） |
| 项目库互检 · 排版 | 包含（0 元） | 包含 |
| 计价 | 0.80 / 0.40 / 1.20 元每千字，0.50 / 0.30 / 1.00 元最低消费 | 2.80 / 1.00 / 2.50 元每千字 |
| 组合包 | — | 29.90 元（预约价） |

**数据表**：`pf_sku`（价格表，后台可改）/ `pf_order`（订单，金额由服务端按 `pf_sku` 重算）/ `pf_waitlist`（高级版预约名单）。

**RPC**：`rpc_pf_pricing`（公开）/ `rpc_pf_quote` / `rpc_pf_order_create` / `rpc_pf_order_pay`（扣 `llm_users.balance`，与 AI 中转站同一钱包）/ `rpc_pf_waitlist_add` / `rpc_pf_wallet`。

**前端流程**：选版本 → 勾检测项（价格实时估）→ 「用余额支付并检测」→ 下单（金额以服务端为准）→ 支付 → 浏览器本地跑引擎 → 报告；报告底部固定有「PaperPass 全库比对 · 高级版 · 升级解锁」锁定卡。

**踩坑**：无参 RPC 不能带 `p_token/p_user_id`（PostgREST 会 404 PGRST202）；站内取数入口要用 `window.__rpc`。
