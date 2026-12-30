# 托管形态发布记录与待办（2026-12-28）

## 已完成的代码与仓库发布

| 仓库 | 版本 | 提交 | 位置 |
| --- | --- | --- | --- |
| `schvinkk/dsh-mediaforge` | `v0.4.1` | `4b9d5fd7616fdd62acacd77847264b0010e5fbc5` | Supabase Edge `mediaforge-api` 全量对齐本地 0.4 接口 + 托管前端下载鉴权修复 |
| `schvinkk/dsh-examboost-ai` | `v4.0.1` | `187f70a29dda9e742bd98b29f862625a42d82e0e` | Supabase Edge `examboost-data` 中文路径参数 URL 解码修复 + 版本对齐 4.0.1 |
| `schvinkk/xiaokai-useful-box` | `main` | `708c75d` | Worker 前端 pin 更新、MediaForge/ExamBoost 静态缓存 key 绑定 commit、静态资源 URL 版本化 |

本地验证结果（均在 VM 上实际执行）：

- MediaForge：`python3 -m unittest discover -s tests` 172 项通过（skipped=1），`node tests/hosted_edge_harness.mjs` 48 项通过，`deno check supabase/functions/mediaforge-api/index.ts` 通过。
- ExamBoost：`python3 -m unittest discover -s tests` 23 项通过，`node tests/examboost-edge-harness.mjs` 65 项通过，`node --test tests/examboost-domain.test.mjs` 30 项通过，`deno check supabase/functions/examboost-data/index.ts` 通过。
- GitHub Actions：MediaForge CI 通过、Release `v0.4.1` 三件资产已生成（PyPI job 仍因 Trusted Publisher 未配置失败，符合预期）；ExamBoost `tests` 工作流通过，`v4.0.1` Release 已创建。

## 尚未部署到线上（需要凭证 / 控制台操作）

线上 Supabase Edge Functions 仍是旧版本（`examboost-data` v25 / `mediaforge-api` v1），Cloudflare Worker 仍运行旧代码（pin 为旧 commit）。代码已推送，但部署需要以下两种凭证之一：

1. Supabase Personal Access Token（`sbp_...`）或 `supabase login` 登录态。完成登录后在三个仓库分别执行：

   ```bash
   cd dsh-examboost-ai && npx supabase functions deploy examboost-data --project-ref kcbnsjcrhnekkltdxuhi
   cd dsh-mediaforge  && npx supabase functions deploy mediaforge-api --project-ref kcbnsjcrhnekkltdxuhi
   ```

   两个仓库的 `supabase/config.toml` 已设置 `verify_jwt = false`，无需额外参数。部署顺序：先 Edge Functions，后 Worker（Worker 新 pin 的前端依赖新 Edge 接口）。

2. Cloudflare 部署权限。当前 wrangler OAuth 可以部署 Worker 脚本，但没有 DNS 编辑权限；且线上域名 `xiaokai-useful-box.us.ci` 当前返回 Cloudflare `1014 CNAME Cross-User Banned`（DNS 记录指向了其他 Cloudflare 账号的 CNAME / 自定义域）。修复方式（任一）：

   - 在 Cloudflare Dashboard → 站点 `xiaokai-useful-box.us.ci` → DNS 中，把根域名记录改为 **AAAA `100::`，Proxied（橙色云）开启**；Worker route `xiaokai-useful-box.us.ci/*` 已通过 API 添加并指向 `xiaokai-useful-box`。
   - 或在 Workers & Pages → `xiaokai-useful-box` → Settings → Domains & Routes 中添加 Custom Domain `xiaokai-useful-box.us.ci`（由 Cloudflare 自动管理 DNS 与证书）。

   域名恢复正常解析后，执行：

   ```bash
   cd xiaokai-useful-box && npx wrangler@4 deploy --config wrangler.toml
   ```

## 部署后验收

```bash
curl -fsS https://xiaokai-useful-box.us.ci/health
curl -fsS "https://kcbnsjcrhnekkltdxuhi.supabase.co/functions/v1/mediaforge-api?route=/api/health"   # version 应为 0.4.1，stage=hosted，capabilities 23 项
curl -fsS "https://kcbnsjcrhnekkltdxuhi.supabase.co/functions/v1/examboost-data?route=/api/health"   # version 应为 4.0.1
curl -fsS https://xiaokai-useful-box.us.ci/mediaforge/ | grep -o 'app.js?v=[0-9a-f]*'
```

并复跑 GitHub Actions 的 `ExamBoost live smoke` / `MediaForge live smoke` 工作流（此前因域名 1014 失败）。
