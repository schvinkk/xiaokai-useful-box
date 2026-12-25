# ExamBoost integration notes

## Repository boundary verified

- The complete standalone ExamBoost frontend is in `schvinkk/dsh-examboost-ai/app/index.html` and `app/static/app.js`.
- The main site's `index.html` contains a separately embedded, namespaced `#examRoot` markup/CSS block.
- The main site's current script imports are `redeem-core.js`, `redeem.js`, and `llmproxy.js`; it does not load the standalone ExamBoost `app.js`.
- The main page contains only a placeholder `postRelayKeyToExam()` hook for `window.__examRelaySync`; that hook does not provide the ExamBoost application logic.

## Integration requirement

Do not mistake the main site's embedded markup for the complete ExamBoost app. The migration must integrate the actual frontend logic and preserve its full feature set. The final integration should:

1. Use one canonical ExamBoost frontend source from the ExamBoost repository, not two diverging copies.
2. Preserve the main site's design and its existing `#examRoot` namespace.
3. Reuse the main site's existing `ai-auth` account session (`xz_acct.key`); validate the key server-side and derive the numeric account ID from `/auth/me`.
4. Route account-authenticated data operations through the same-origin Cloudflare Worker to the Supabase Edge Function, which keeps service-role access server-side.
5. Port all non-data domain operations (question bank, grading, FSRS, paper workshop, K12, materials, AI orchestration) before removing the legacy Python service.
6. Keep all user data and uploads in Supabase Postgres/Storage with RLS and private-bucket ownership policies.

## Current status

The Cloudflare Worker proxy is only a backend transport scaffold. It is not yet called by the main page's ExamBoost UI. No production route is switched by this draft.
