#!/usr/bin/env bash
# 部署 Cloudflare Worker（静态站 + Supabase 反代 + Durable Object 限流）
# 用法：CLOUDFLARE_API_TOKEN=cfut_… CLOUDFLARE_ACCOUNT_ID=… bash worker/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export CLOUDFLARE_API_TOKEN="${CLOUDFLARE_API_TOKEN:?需要 Cloudflare API Token}"
export CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:?需要 Cloudflare Account ID}"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
# 只把站点要用的静态文件放进暂存目录。
   .git/worker/sql/test 这些不上传：仓库历史、数据库脚本、测试用例没必要公开
   （之前 /sql/01_schema.sql 就能在公网直接下到）
tar -cf - --exclude='./.git' --exclude='./worker' --exclude='./sql' --exclude='./test' \
        --exclude='./.gitignore' --exclude='./wrangler.toml' --exclude='./README.md' \
        --exclude='./SECURITY.md' . | tar -xf - -C "$STAGE"
npx --yes wrangler@3 deploy --config wrangler.toml --assets "$STAGE"