# ExamBoost main-site migration notes

## Deployed architecture

- GitHub is the source of truth for the main site and canonical ExamBoost frontend.
- The Cloudflare Worker `xiaokai-useful-box` serves the main site and the canonical ExamBoost iframe on the same origin.
- The iframe uses the existing main-site account session. Its account key is sent with a source/target-origin-checked `xkb-account-key` message and held in iframe memory; it is not a paid relay credential.
- The Worker routes ExamBoost data requests to Supabase Edge Function `examboost-data` v22.
- Supabase Postgres is the durable account-scoped data store. The Worker no longer contains a Render origin or legacy Render API proxy.
- The frontend Supabase flag is ON. The frontend fails closed for missing login or any route that is not in the migrated route inventory.

## Live verification

- Main-site root, iframe entry and canonical app JS return HTTP 200.
- Unauthenticated Supabase gateway requests return HTTP 401.
- The old `/examboost-legacy-api/*` route returns HTTP 410.
- Two disposable test accounts passed account isolation, note write/read, cross-account delete protection and 19-dataset backup/restore.
- Free-first AI provider discovery and a real chat completion passed with Kilo/Pollinations.
- The temporary test accounts were deleted after the checks.
- The Render Free service remains present only as a short-term rollback reference. It has no environment variables and has received no requests since the Supabase cutover.

## Final closeout

- Complete browser regression for all major views and mobile behavior.
- After a short stability window, delete the unused Render service and revoke any separate Render API token. Do not revoke unrelated Cloudflare or Supabase credentials.
