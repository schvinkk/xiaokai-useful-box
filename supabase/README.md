# Supabase backend for 小K的小匣子

Project ref: `kcbnsjcrhnekkltdxuhi`

The active project has these Edge Functions:

- `ai-auth` (version 16): main-site account auth and AI relay.
- `ensure-session` (version 4): session bootstrap.
- `llm-proxy` (version 14): LLM proxy; uses project secrets `DSH_API_KEY` and `DSH_BASE_URL` rather than an embedded upstream credential. Its public `/health` probe checks NVIDIA, AMD and DSH upstream reachability and reports only HTTP status or sanitized network error codes, never credentials.
- `examboost-data` (version 25): maintained in the `kk-ai-examboost` repository（原 `dsh-examboost-ai` 已更名）.
- `mediaforge-api` (version 1): maintained in the `dsh-mediaforge` repository.

Gateway JWT verification is disabled for the listed functions because the deployed handlers use the site's custom account/session validation. Do not remove those checks.

The deployed `ai-auth` and `llm-proxy` functions read gateway/provider settings from Supabase Edge Function secrets: `NVIDIA_API_KEY`, `DSH_BASE_URL`, `DSH_API_KEY`, `AMD_API_KEY`, and optional `NVIDIA_ALLOWLIST`. The project URL and service-role credential are supplied by Supabase. `ensure-session` also reads `SUPABASE_ANON_KEY`. Keep all secret values in Supabase; never commit them or expose the service-role key to the browser or Cloudflare Worker.

The `ai-auth`, `ensure-session`, and `llm-proxy` sources have been synced from the live project. `ai-auth` now checks provider reachability before advertising DSH/AMD models; unreachable DSH models are omitted from `/v1/models` and `/upstreams`. The `llm-proxy` no longer contains a literal upstream credential; it reads the project-level `DSH_API_KEY` and `DSH_BASE_URL` secrets and exposes a non-sensitive upstream reachability status. `llm-proxy` now routes NVIDIA model IDs to the project `NVIDIA_API_KEY`, AMD model IDs to `AMD_API_KEY`, and `deepseek-account/*` models to the DSH endpoint. This removes the missing `gateway.xiaokai-useful-box.us.ci` DNS hostname as a blocker for NVIDIA/AMD models; DSH account-backed models remain unavailable until a valid `DSH_BASE_URL` is configured. The public health route checks configured provider reachability and never exposes keys. Existing database migration SQL still needs to be backfilled before this repository is a fully reproducible disaster-recovery source.


## Database hardening tracked on 2026-12-26

The following live database hardening changes are now represented by migrations in this repository:

- `lock_down_internal_llm_tables`: enables RLS and removes direct API-role privileges from internal quota/redemption tables; restricts the signup rate-limit RPC to `service_role`.
- `pin_function_search_paths`: pins search paths for the nine functions previously flagged by the advisor.
- `restrict_password_hash_rpcs`: restricts bcrypt helper RPCs to `service_role`.
- `restrict_backend_only_rpcs`: restricts billing and contributor-node backend primitives to `service_role`; the public `ai-auth` Edge Function remains the intended entry point.
- `add_foreign_key_indexes`: adds covering indexes for the previously unindexed foreign keys.
- `throttle_promo_admin_rpcs`: applies the shared admin password-attempt throttle to the promo management RPCs.
- `remove_broad_settings_policy_and_duplicate_indexes`: removes the unrestricted `app_settings` read policy while retaining its allow-list, and removes duplicate `post_acceptances` indexes.

This does **not** yet make the repository a complete disaster-recovery source: older historical migration SQL still needs to be backfilled. The live `llm-proxy` source is now tracked here, contains no literal upstream credential, and reads the project-level `DSH_API_KEY`/`DSH_BASE_URL` secrets.
