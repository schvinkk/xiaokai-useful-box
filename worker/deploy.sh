#!/usr/bin/env bash
# 部署 Cloudflare Worker（静态站 + Supabase 反代 + Durable Object 限流）
# 用法：CLOUDFLARE_API_TOKEN=cfut_… CLOUDFLARE_ACCOUNT_ID=… bash worker/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export CLOUDFLARE_API_TOKEN="${CLOUDFLARE_API_TOKEN:?需要 Cloudflare API Token}"
export CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:?需要 Cloudflare Account ID}"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
# 只把站点要用的静态文件放进暂存目录：.git 与 worker/ 目录不上传，避免把仓库历史公开出去
tar -cf - --exclude='./.git' --exclude='./worker' --exclude='./.gitignore' . | tar -xf - -C "$STAGE"
npx --yes wrangler@3 deploy --config wrangler.toml --assets "$STAGE"