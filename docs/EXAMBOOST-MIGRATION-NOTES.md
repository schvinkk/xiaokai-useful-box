# ExamBoost integration notes

## Unified deployment

- Canonical app source: `schvinkk/kk-ai-examboost/app/`（原 `dsh-examboost-ai` 已更名，Worker 固定 commit 仍可直接读取）.
- Main site: `schvinkk/xiaokai-useful-box`.
- Cloudflare Worker: `xiaokai-useful-box`, current deployed latest deployed version.
- Supabase Edge Function: `examboost-data`, current deployed version **24 (ACTIVE)**.
- The Worker serves the main site and the canonical ExamBoost frontend at same-origin `/examboost-app/`; it pins app source commit `f7990ae7c7d758f4888c8e5ee0364bf8339e8284`.
- The existing Cloudflare `ASSETS` binding and `RATE` Durable Object binding are preserved.
- The old copied `#examRoot` UI is replaced by a same-origin iframe. Embedded sizing reports content height to the host so mobile scrolling remains natural.
- The main site's existing `xz_acct.key` is sent through a source/target-origin-checked `xkb-account-key` message and held in iframe memory. It is an account-auth credential, never a paid relay key.

## API and data flow

1. ExamBoost frontend sends API requests to same-origin `/examboost-data/data`.
2. Cloudflare Worker forwards the request to Supabase `examboost-data`, preserving the account Authorization header and adding the public Supabase publishable key.
3. Edge Function validates the existing `sk_proxy_*` key against `ai-auth /auth/me`, derives the numeric `llm_users.id` and accesses account data with its server-side service-role key.
4. Learning data is stored in `public.eb_account_data` by `(account_id, dataset)`; custom model settings and API keys are stored separately in `public.eb_account_settings`.
5. Both tables have RLS enabled and no `anon` or `authenticated` table grants. Service-role credentials never reach the browser.

## Render status

- Render is no longer a runtime dependency.
- The Worker contains no Render origin or fallback.
- `/examboost-legacy-api/*` returns HTTP 410 (`legacy_backend_removed`).
- The old Render Free service is still present only as an unused resource. It may be deleted after final two-account isolation and representative study/AI workflow acceptance. No production users or production learning data exist, so there is no production data to migrate from Render.

## Verification already passed

- GitHub Actions site validation and Worker syntax checks.
- Live domain Worker health check.
- Main-site HTML contains the ExamBoost iframe and account-key relay.
- Canonical app HTML and JavaScript are served from the Worker.
- Supabase gateway rejects unauthenticated requests with HTTP 401.
- Temporary test account can register through the existing main-site auth, write/read its profile through the Supabase gateway, export all 19 datasets with a valid SHA-256 checksum, and reset its data.
- Temporary smoke accounts were deleted after the test.
- Legacy Render bridge returns HTTP 410.
- ExamBoost Python/Node/Deno CI checks pass.

## Remaining acceptance

- Dedicated two-account isolation test: account A must not read, overwrite, delete or infer account B's data.
- Representative end-to-end tests for answer recording/FSRS, material import and generation, paper assembly/rendering and one free AI request.
- After those checks pass, delete the unused Render service and revoke its token.

