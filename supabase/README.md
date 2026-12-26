# Supabase backend for 小K的小匣子

Project ref: `kcbnsjcrhnekkltdxuhi`

The active project has these Edge Functions:

- `ai-auth` (version 15): main-site account auth and AI relay.
- `ensure-session` (version 4): session bootstrap.
- `llm-proxy` (version 5): LLM proxy.
- `examboost-data` (version 24): maintained in the `dsh-examboost-ai` repository.
- `mediaforge-api` (version 1): maintained in the `dsh-mediaforge` repository.

Gateway JWT verification is disabled for the listed functions because the deployed handlers use the site's custom account/session validation. Do not remove those checks.

The deployed `ai-auth` function reads provider settings from Supabase Edge Function secrets: `NVIDIA_API_KEY`, `DSH_BASE_URL`, `DSH_API_KEY`, `AMD_API_KEY`, and optional `NVIDIA_ALLOWLIST`. The project URL and service-role credential are supplied by Supabase. `ensure-session` also reads `SUPABASE_ANON_KEY`. Keep all secret values in Supabase; never commit them or expose the service-role key to the browser or Cloudflare Worker.

The `ai-auth` and `ensure-session` sources have been synced from the live project. The `llm-proxy` source still needs a safe source review before it can be added to GitHub. Existing database migration SQL also needs to be backfilled before this repository is a fully reproducible disaster-recovery source.
