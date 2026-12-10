# 小K的小匣子（xiaokai-useful-box）

村里人的万能小匣子：**邻里互助**（发布、接单、站内聊）**＋打开就能用的小工具**。

单文件网页 + Supabase 后端 + Cloudflare Worker（可选）。

- 线上地址：<https://schvinkk.github.io/xiaokai-useful-box/>
- 前端：GitHub Pages，源文件就是根目录的 `index.html`（无构建、无依赖、无框架）
- 后端：Supabase 项目 `kcbnsjcrhnekkltdxuhi`（Postgres + PostgREST + Edge Functions）
- 边缘：Cloudflare Worker（静态托管 + API 代理 + 支付回调，见 `cf/`）

改完直接 push 到 `main` 就自动上线，不需要任何构建步骤。

## 两层结构

| 层 | 内容 | 交互方式 |
|---|---|---|
| **邻里互助** | 20 个分类：快递代取、跑腿代办、便民拼车、农产品直卖、零工招聘、二手闲置、农机租赁、助农帮销…… | 发布一条 → 别人接单 → 站内聊 |
| **小工具箱** | 查重润色、算账帮手、优惠券、单位换算、条款自查 | **点开直接出结果**，不用发布任何东西 |

工具型分类（优惠券、AI 查重润色）已经从发布分类里移出 —— 用户点分类找不到能用的功能，比没有还糟。

---

## 文件

| 文件 | 作用 |
|---|---|
| `index.html` | 全部：HTML + CSS + JS 都在这一个文件里 |
| `favicon.svg` | 图标（也用作 PWA 图标和微信/浏览器标签图标） |
| `site.webmanifest` | 让手机浏览器可以"添加到主屏幕" |
| `_headers` | GitHub Pages 自定义响应头 |
| `.nojekyll` | 关闭 Jekyll 处理，加快构建 |

---

## 数据契约（前端 ↔ Supabase）

**只用 API 暴露的公开 key**（`sb_publishable_...`，写死在 `index.html` 顶部），没有 service role key，前端能看到的一切都是本来就公开的。

### 表

| 表 | 用途 | 匿名权限 |
|---|---|---|
| `posts` | 需求 / 信息 / 接龙 | 读（**不含 contact 列**）、插入；不能直接 UPDATE / DELETE |
| `payments` | 定金/尾款的**记账**（钱直接到对方，平台不经手） | **完全不可读不可写**；只能由付款类 RPC 碰 |
| `post_acceptances` | 接单记录 | 只读（由 RPC 写入） |
| `group_joins` | 接龙的参与登记（一条 = 一个令牌报了一份） | **完全不可读、不可写**；只能由 `rpc_join_group` / `rpc_leave_group` / `rpc_my_joins` 碰 |
| `threads` / `messages` | 站内消息（一个帖子一个会话） | **完全不可读、不可写**；只能由消息类 RPC 碰（RLS 尚未开启，见「已知取舍」） |
| `announcements` | 村务公告 | 只读；村委会在 Supabase 后台 Table Editor 里增删改 |
| `moments` / `moment_likes` / `moment_comments` | 邻里动态 | 前端暂未接入（依赖登录） |
| `profiles` / `app_settings` | 预留 | 前端暂未使用 |

### `posts` 关键列

`category, title, detail, village, expected_time, reward, contact, status, is_demo, author_name, created_at, owner_token, acceptor_token, author_id, updated_at, province, city, district, town, identity, manage_code, expires_at, closed_by_full, deadline, max_qty, joined, unit, qty_desc, con_dition, pickup_date`

- `contact`：**数据库层禁止匿名 SELECT**。手机号只能通过下面的 RPC 取到。
- `owner_token` / `acceptor_token`：**设备令牌**，客户端生成后存在 localStorage。用来识别"这条是我发的 / 这条是我接的"。
  ⚠️ 这是**便利性机制，不是安全边界**——真正的安全边界需要登录，见文末「升级路线」。
- `province / city / district / town / identity`：省市区镇 + 身份（`both` / `farm` / `city`），首页按这三层筛。
- `manage_code`：发布时生成的一次性管理码（形如 `HM6A4662AFC3`）。**手机换了、清过缓存**之后凭它 + 编号找回并删除自己发的内容。
- `expires_at`：默认 30 天后过期，过期后列表不再展示（`rpc_cleanup_expired` 负责收尾）。没人接的单子不会永远挂在那里。
- `closed_by_full`：接龙是否因为**满员**自动关闭（用来和"发帖人手动关掉"区分）。
- 列名就是 `con_dition`（不是 `condition`，`condition` 是 Postgres 保留字）。前端 JSON key 也照抄这个拼写。

### RPC（`POST /rest/v1/rpc/<名字>`）

| 函数 | 参数 | 作用 |
|---|---|---|
| `rpc_create_post` | 20 个具名参数（见下） | 发布。服务端生成 `manage_code`、`expires_at` |
| `rpc_accept_post` | `p_post_id, p_token` | 抢单（带行锁，防并发双接）；只返回 `thread_id`，**不再返回 `contact`** |
| `rpc_my_posts` | `p_token` | 我发布的 + 我接的单，每行带 `role`(`owner`/`acceptor`)；**能看到 contact 的两个通道之一** |
| `rpc_get_contact` | `p_post_id, p_token` | 按需单独取一次手机号（自己发的或自己接的才行） |
| `rpc_set_status` | `p_post_id, p_token, p_status` | 改成 `进行中` / `已完成`；只有发布方或接单方能改 |
| `rpc_edit_post` | `p_post_id, p_token, p_patch` | 发布方编辑自己的内容 |
| `rpc_delete_post` | `p_post_id, p_token` | 发布方删除自己的内容 |
| `rpc_close_post` | `p_post_id, p_token` | 发帖人手动关掉接龙（不改状态机，只关报名） |
| `rpc_posts_by_code` | `p_code` | **清过缓存后**凭管理码找回自己的帖子 |
| `rpc_join_group` | `p_post_id, p_token` | 接龙报名。返回 `{ok, joined, max_qty, full}` 或 `{ok:false, reason}` |
| `rpc_leave_group` | `p_post_id, p_token` | 退出接龙，名额让回去 |
| `rpc_my_joins` | `p_token` | 我参与过的接龙（每条带 `post_created_at`） |
| `rpc_open_thread` / `rpc_my_threads` | `p_post_id, p_token` / `p_token` | 打开 / 列出站内会话 |
| `rpc_thread_messages` | `p_thread_id, p_token` | 读消息（**必须传自己的令牌**，否则看不到） |
| `rpc_send_message` | `p_thread_id, p_token, p_body` | 发消息 |
| `rpc_stats` | — | 首页统计 `{total, open, taken, expired, provinces}` |
| `rpc_cleanup_expired` | — | 把过期的单子标记掉 |
| `rpc_admin_check/list/delete_post/edit_post` | `p_password` 等 | 管理后台（密码 [管理密码见本地私密信息文件]，bcrypt 存服务端）。**20 次失败锁 10 分钟** |
| `rpc_set_pay_code` | `p_post_id, p_token, p_code, p_amount` | 发布者填自己的收款码和定金金额 |
| `rpc_create_payment` | `p_post_id, p_token, p_amount_cents, p_stage, p_note` | 约定一笔定金/尾款/全款。**只有这条信息的双方能建**，单笔上限 500 元 |
| `rpc_mark_paid` / `rpc_confirm_payment` / `rpc_cancel_payment` | `p_payment_id, p_token` | 付款方标记「已转」/ 收款方标记「已收到」/ 取消 |
| `rpc_my_payments` | `p_token` | 我参与的定钱单（我付的 + 我收的） |

**返回结构不统一，别猜**：`rpc_my_posts` / `rpc_my_joins` / `rpc_get_contact` / `rpc_join_group` 返回**带 `ok` 的对象**（`{ok:true, posts:[...]}` 这种）；`rpc_my_threads` / `rpc_thread_messages` / `rpc_posts_by_code` 返回**裸数组**。前端 `loadMine()` 之前就是因为按裸数组解析 `rpc_my_posts`，导致"同步不了"。

状态机：`待接单 → 已接单 → 进行中 → 已完成`（不能回退）。接龙类的帖子用 `招募中`，满了自动转 `closed_by_full`。
另有触发器限制同一设备令牌 1 小时内最多发 10 条（`posts_rate_guard`）。

### 接龙（预订接龙）是怎么存的

`posts` 上只存聚合值（`max_qty` / `joined` / `deadline` / `unit` / `qty_desc`），**谁报了名存在 `group_joins` 里**——一条 `(post_id, token)` 一行，`unique(post_id, token)` 保证同一台设备不会重复占两个名额。

- 报名：`rpc_join_group` 在同一个事务里 `insert ... on conflict do nothing`、重新 `count(*)` 回写 `joined`、满了就把 `closed_by_full` 置真。
- 退出：`rpc_leave_group` 删行、重算 `joined`，如果原来是满员关掉的，会**自动恢复成 `招募中`**。
- 为什么不用 `posts.joined` 直接 `+1`：并发点两下会超卖超额。计数永远从 `group_joins` 数出来。

拒绝原因（`{ok:false, reason}`）：
`BAD_TOKEN`（令牌太短/为空）、`NOT_FOUND`、`NOT_GROUP`（不是接龙帖）、`OWN_POST`（不能接自己的）、`ALREADY_JOINED`、`CLOSED`（发帖人关了）、`EXPIRED`（过期了）。前端逐个翻译成中文提示，不吞错。

---

## 上线前必须改的 2 处

1. **`index.html` 里的 `VILLAGE_CONTACTS`**（搜这个变量名）——现在是 `0000-00000000` 占位电话，换成你们镇真实号码。
2. **公告数据**——去 Supabase 后台 `announcements` 表，把 4 条 `is_demo = true` 的示例删掉或改成真公告；新增公告直接 Insert row。

---

## 管理密码

管理后台密码**不写在这个仓库里**（这是公开仓库，写了就等于公开）。

- 服务端存的是 bcrypt 哈希，前端不存明文
- 密码由站点维护者自己保管，见本机 `xz-analysis/私密信息.md`
- 连续 20 次输错锁 10 分钟
- 改密码：在 Supabase 后台改 `admin_secret` 表里 `delete_pass` 的值

## 已知取舍

- **没有登录**：所以"我发布的/我的接单/收藏"换设备不同步（清了浏览器数据就丢），得靠 `manage_code` 找回；且别人若拿到你的设备令牌可以冒充你改你自己的帖子。
- **`threads` / `messages` 两张表的 RLS 还没开**（这两张表目前是空的，前端所有读写都走 `SECURITY DEFINER` 函数，`anon` 没有表级权限）。一旦要往里放真实聊天记录，**必须先执行**：
  ```sql
  alter table public.threads  enable row level security;
  alter table public.messages enable row level security;
  revoke all on public.threads, public.messages from anon, authenticated;
  ```
  并把 `rpc_thread_messages` 的参与者校验（要求 `owner_token` 或 `partner_token` 等于传进来的 `p_token`）保留住——这条校验加上之后，越权读别人的会话已经会返回空。
- **接龙没有"一人多份"**：一台设备一个帖子只能报 1 份，想帮邻居带要邻居自己点。做多份得改 `group_joins` 的 `unique(post_id, token)`。
- **`github.io` + `supabase.co` 在国内裸网不稳定**，微信里打开 github.io 可能被拦截。真要让村民用，建议换国内托管 + 国内后端，或做回微信小程序。
- **定钱功能平台不经手资金**：发布者填自己的微信/支付宝收款码，付款人直接转给对方，平台只记「约定多少钱、付没付、收没收到」。这样平台是「信息中介 + 记账人」，**不构成无证经营支付结算业务（二清）**。单笔上限 500 元，避免变成资金池。
- **前端读不到数据时会退回内置示例数据**，并在页顶显示红色横幅明确告知"别人看不到你发的内容"——不会静默假装成功。

---

## 升级路线：接入 Supabase 匿名登录（推荐，能真正锁住所有权）

1. Supabase 后台 → **Authentication → Sign In / Providers → 勾选 Enable Anonymous Sign-Ins**。
2. 执行迁移（把旧的 `auth.uid()` 系函数重新放开 + 让所有权走 `author_id`）：

```sql
-- 新数据写入时带上真实 uid
alter table public.posts add column if not exists author_id uuid;

-- 用真身份替代设备令牌做所有权判断
create policy "auth_update_own" on public.posts for update to authenticated
  using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "auth_delete_own" on public.posts for delete to authenticated
  using (author_id = auth.uid());

-- 恢复上一批为收口而禁用的函数
grant execute on function public.create_post(text,text,text,text,text,text,text,text) to anon, authenticated;
grant execute on function public.accept_post(bigint) to anon, authenticated;
grant execute on function public.set_post_status(bigint,text) to anon, authenticated;
grant execute on function public.get_post_contact(bigint) to anon, authenticated;
grant execute on function public.delete_my_post(bigint) to anon, authenticated;
grant execute on function public.toggle_moment_like(bigint) to anon, authenticated;
grant execute on function public.add_moment_comment(bigint,text,text) to anon, authenticated;
```

3. 前端在 `index.html` 顶部把 `TOKEN` 换成 `auth.uid()`，即可把设备令牌整套替换掉。

---

## 为什么要有小工具箱

邻里互助本身很难直接变现：抽成在熟人村里行不通（大家直接私下交易），信息费也没人买。

**能变现的是「只有平台能做的事」。** 小工具免费用把人拉过来，用得深了就愿意付费：

- 算账帮手 → 记账本（导出、多成员共享）收费
- 查重润色 → 批量/长文本处理收费
- 优惠券 → **本地商户推广位**（唯一能收商家钱的点：10 张 5 元、50 张 20 元）
- 分类置顶 → 3 天 5 元、7 天 10 元

收费方式全用自己的收款码 + 数据库一个激活码字段，**零成本、不需要营业执照、不需要 ICP 备案**。

详见 `变现路径.md`。

## 回滚

本次网页化改造之前的版本永久保存在分支 **`backup/pre-web-v2`**。回滚：

```bash
git checkout main
git checkout backup/pre-web-v2 -- index.html
git commit -am "revert: 回滚到网页化改造前的版本"
git push
```

数据库回滚需要手动执行 `migrations/` 里对应文件的反向操作；旧版前端只是读 `posts` 表，不受新列影响。
