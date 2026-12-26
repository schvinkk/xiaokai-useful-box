#!/usr/bin/env bash
# 一键部署 Cloudflare Worker。
#
# 为什么要有这个脚本：主站 HTML/JS 是从固定 commit（SITE_HTML_COMMIT）回源的，
# 改了前端却忘了提升 pin，线上就会一直发旧版本——静默、且很难发现。
# 脚本会先拒绝"前端有未提交改动"的情况，再把 pin 自动对齐当前 HEAD，最后 wrangler@4 部署。
#
# 用法：
#   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… bash worker/deploy.sh ["提交说明"]
#   带 GITHUB_TOKEN 时可自动把 pin 提交推回 main：GITHUB_TOKEN=ghp_… bash worker/deploy.sh
#
# 注意：wrangler 必须 @4。@3 会报 provisioned_class_missing_from_config（Durable Object 已 provisioned）。
set -euo pipefail
cd "$(dirname "$0")/.."

export CLOUDFLARE_API_TOKEN="${CLOUDFLARE_API_TOKEN:?需要 Cloudflare API Token}"
export CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:?需要 Cloudflare Account ID}"

FRONTEND_FILES="index.html yangmao.js toolbox.js llmproxy.js redeem.js redeem-core.js data/deals.json"
dirty=$(git status --porcelain -- $FRONTEND_FILES || true)
if [ -n "$dirty" ]; then
  echo "✗ 前端/数据文件有未提交改动，先 commit 再部署，否则 pin 指向的仍是旧内容：" >&2
  echo "$dirty" >&2
  exit 1
fi

NEW=$(git rev-parse --short HEAD)
PIN=$(sed -nE 's/.*const SITE_HTML_COMMIT = "([0-9a-f]+)".*/\1/p' worker/src/index.js)
MSG="${1:-更新静态资源}"

if [ "$NEW" != "$PIN" ]; then
  echo "→ pin $PIN → $NEW"
  sed -i -E "s/const SITE_HTML_COMMIT = \"[0-9a-f]+\";/const SITE_HTML_COMMIT = \"$NEW\";/" worker/src/index.js
  git add worker/src/index.js
  git commit -m "chore(worker): pin $NEW — $MSG"
  if [ -n "${GITHUB_TOKEN:-}" ]; then
    git push "https://x-access-token:${GITHUB_TOKEN}@github.com/schvinkk/xiaokai-useful-box.git" HEAD:main
  else
    git push origin HEAD:main
  fi
else
  echo "→ pin 已对齐 $NEW"
fi

# 改了回源/缓存逻辑时手动 CACHE_EPOCH +1（e3 → e4），否则边缘可能继续吐旧响应
npx --yes wrangler@4 deploy --config wrangler.toml
echo "✓ 部署完成，记得跑 test/ 与第 8.4 节验证清单"