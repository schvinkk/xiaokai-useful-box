# 乡镇便民（xiangzhen-bianmin）

乡镇邻里信息发布与撮合的**单文件网页** + Supabase 后端。

- 线上地址：<https://schvinkk.github.io/xiangzhen-bianmin/>
- 前端：GitHub Pages，源文件就是根目录的 `index.html`（无构建、无依赖、无框架）
- 后端：Supabase 项目 `kcbnsjcrhnekkltdxuhi`（Postgres + PostgREST + Auth）

改完直接 push 到 `main` 就自动上线，不需要任何构建步骤。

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
| `posts` | 需求 / 信息 | 读（**不含 contact 列**）、插入；不能直接 UPDATE / DELETE |
| `post_acceptances` | 接单记录 | 只读（由 RPC 写入） |
| `announcements` | 村务公告 | 只读；村委会在 Supabase 后台 Table Editor 里增删改 |
| `moments` / `moment_likes` / `moment_comments` | 邻里动态 | 前端暂未接入（依赖登录） |
| `profiles` / `app_settings` | 预留 | 前端暂未使用 |

### `posts` 关键列

`category, title, detail, village, expected_time, reward, contact, status, is_demo, author_name, created_at, owner_token, acceptor_token, author_id, updated_at`

- `contact`：**数据库层禁止匿名 SELECT**。手机号只能通过下面的 RPC 取到。
- `owner_token` / `acceptor_token`：**设备令牌**，客户端生成后存在 localStorage。用来识别"这条是我发的 / 这条是我接的"。
  ⚠️ 这是**便利性机制，不是安全边界**——真正的安全边界需要登录，见文末「升级路线」。

### RPC（`POST /rest/v1/rpc/<名字>`）

| 函数 | 参数 | 作用 |
|---|---|---|
| `rpc_accept_post` | `p_post_id, p_token` | 抢单（带行锁，防并发双接）；成功时返回 `contact` |
| `rpc_my_posts` | `p_token` | 我发布的 + 我接的单，**唯一能看到 contact 的通道** |
| `rpc_set_status` | `p_post_id, p_token, p_status` | 改成 `进行中` / `已完成`；只有发布方或接单方能改 |
| `rpc_edit_post` | `p_post_id, p_token, p_patch` | 发布方编辑自己的内容 |
| `rpc_delete_post` | `p_post_id, p_token` | 发布方删除自己的内容 |

状态机：`待接单 → 已接单 → 进行中 → 已完成`（不能回退）。
另有触发器限制同一设备令牌 1 小时内最多发 10 条。

---

## 上线前必须改的 2 处

1. **`index.html` 里的 `VILLAGE_CONTACTS`**（搜这个变量名）——现在是 `0000-00000000` 占位电话，换成你们镇真实号码。
2. **公告数据**——去 Supabase 后台 `announcements` 表，把 4 条 `is_demo = true` 的示例删掉或改成真公告；新增公告直接 Insert row。

---

## 已知取舍

- **没有登录**：所以"我发布的/我的接单/收藏"换设备不同步，且别人若拿到你的设备令牌可以冒充你改你自己的帖子。
- **`github.io` + `supabase.co` 在国内裸网不稳定**，微信里打开 github.io 可能被拦截。真要让村民用，建议换国内托管 + 国内后端，或做回微信小程序。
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

## 回滚

本次网页化改造之前的版本永久保存在分支 **`backup/pre-web-v2`**。回滚：

```bash
git checkout main
git checkout backup/pre-web-v2 -- index.html
git commit -am "revert: 回滚到网页化改造前的版本"
git push
```

数据库回滚需要手动执行 `migrations/` 里对应文件的反向操作；旧版前端只是读 `posts` 表，不受新列影响。
