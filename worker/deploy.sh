#!/usr/bin/env bash
# 部署 Cloudflare Worker（GitHub 静态文件代理 + Supabase 反代 + Durable Object 限流）
# 用法：CLOUDFLARE_API_TOKEN=cfut_… CLOUDFLARE_ACCOUNT_ID=… bash worker/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export CLOUDFLARE_API_TOKEN="${CLOUDFLARE_API_TOKEN:?需要 Cloudflare API Token}"
export CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:?需要 Cloudflare Account ID}"
npx --yes wrangler@3 deploy --config wrangler.toml
