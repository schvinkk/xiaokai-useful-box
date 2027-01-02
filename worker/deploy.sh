#!/usr/bin/env bash
# 一键部署 Cloudflare Worker。
#
# 为什么要有这个脚本：主站 HTML/JS 是从固定 commit（SITE_HTML_COMMIT）回源的，
# 改了前端却忘了提升 pin，线上就会一直发旧版本——静默、且很难发现。
# 脚本会先拒绝"前端有未提交改动"的情况，再把 pin 对齐到"最后一个改了前端内容的 commit"，
# 最后 wrangler@4 部署。
#
# 关键点：pin 必须指向「有前端内容改动的那个 commit」，不能用 git HEAD。
# 否则每次 pin 提交都会让自己成为新的 HEAD → 下一次又被判成不一致 → 再提交
# （历史里会被 pin 提交刷屏，且 pin 指的 commit 里前端内容并不可靠）。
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

# blocks-native.js / blocks-native.css 也必须在内：它们改了但 pin 没跟上，线上就是 404 的空白板块。
FRONTEND_FILES="index.html yangmao.js toolbox.js llmproxy.js redeem.js redeem-core.js data/deals.json blocks-native.js blocks-native.css"

dirty=$(git status --porcelain -- $FRONTEND_FILES || true)
if [ -n "$dirty" ]; then
  echo "✗ 前端/数据文件有未提交改动，先 commit 再部署，否则 pin 指向的仍是旧内容：" >&2
  echo "$dirty" >&2
  exit 1
fi

# 取「最后一个改动了前端文件内容的 commit」——忽略只碰 worker/ 的 pin 提交。
CONTENT=$(git log -1 --format=%h -- $FRONTEND_FILES)
if [ -z "$CONTENT" ]; then
  echo "✗ 找不到前端文件的提交历史" >&2
  exit 1
fi

PIN=$(sed -nE 's/.*const SITE_HTML_COMMIT = "([0-9a-f]+)".*/\1/p' worker/src/index.js)
MSG="${1:-更新静态资源}"

if [ "$CONTENT" != "$PIN" ]; then
  echo "→ pin $PIN → $CONTENT"
  sed -i -E "s/const SITE_HTML_COMMIT = \"[0-9a-f]+\";/const SITE_HTML_COMMIT = \"$CONTENT\";/" worker/src/index.js
  git add worker/src/index.js
  git commit -m "chore(worker): pin $CONTENT — $MSG" || true
  if [ -n "${GITHUB_TOKEN:-}" ]; then
    for i in 1 2 3 4 5; do
      git -c http.version=HTTP/1.1 push "https://x-access-token:${GITHUB_TOKEN}@github.com/schvinkk/xiaokai-useful-box.git" HEAD:main && break
      echo "  push 重试 $i"; sleep 5
    done
  fi
else
  echo "→ pin 已对齐 $CONTENT"
fi

# 改了回源/缓存逻辑时手动 CACHE_EPOCH +1（e4 → e5），否则边缘可能继续吐旧响应
npx --yes wrangler@4 deploy --config wrangler.toml
echo "✓ 部署完成，记得跑 test/ 与第 8.4 节验证清单"
