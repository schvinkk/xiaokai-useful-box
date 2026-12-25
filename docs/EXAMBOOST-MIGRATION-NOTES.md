# ExamBoost integration notes

## Canonical frontend and main-site embedding

- The canonical frontend is maintained in `schvinkk/dsh-examboost-ai/app/index.html` and `app/static/`.
- The main site's former copied `#examRoot` markup has been replaced on this draft branch by a same-origin iframe to `/examboost-app/`. This avoids keeping a second, incompatible copy of the app markup and IDs.
- The Cloudflare Worker serves the pinned canonical frontend files under `/examboost-app/`, rewrites static asset and manifest paths, and scopes the service worker/cache to that path.
- The iframe is same-origin on the primary domain and runs with `?embed=1` so its native top navigation is adapted to the host page. It reports its content height to the parent, avoiding an unnecessarily nested scroll area. The main site's existing `xz_acct.key` is sent using a target-origin-restricted `xkb-account-key` postMessage and held in iframe memory; it is never treated as a paid relay key.
- The app's API base is explicitly set to `/examboost-legacy-api` in the embedded build so the app's config response cannot bypass the Worker.

## Staged API cutover

- The Worker provides `/examboost-data/data` for Supabase-backed routes.
- The Worker temporarily provides `/examboost-legacy-api/api/*` as a no-store same-origin proxy to the existing Render Free service. This is a transition bridge for routes that are not yet ported; it preserves the legacy device partition header but explicitly strips `X-Relay-Key` so the new host does not invoke the paid account-balance relay.
- The frontend migration flag is deliberately injected as `false` in the embedded HTML at this stage. This means the first deployment restores the complete original UI without silently redirecting live user data into a partially tested backend.
- The flag can be changed only after the corresponding Edge Function version and route-level tests pass. Remove the legacy proxy only after every remaining endpoint has a verified Supabase/Storage implementation and old data has been reconciled.

## Security boundary

- Reuse the main site's existing `ai-auth` account session (`xz_acct.key`); validate the key server-side and derive the numeric account ID from `/auth/me`.
- Keep Supabase service-role credentials inside the Edge Function. Never expose them to the browser.
- Keep `eb_account_data` RLS enabled with no `anon` or `authenticated` table grants; the Edge Function uses service-role access only after validating the account key.

## Current status

The iframe, static-asset route, responsive sizing, staged legacy API proxy and account-key relay exist on this draft branch. GitHub Worker syntax and site validation checks passed on the branch before the latest responsive sizing change; CI is running again for the newest commit. The branch is not deployed to production. The legacy Render proxy remains in place temporarily; this is not the final hosting topology and does not authorize deleting the service or its token.
