-- Pin search_path on all functions flagged by the Supabase advisor.
-- These functions are invoker-security; this removes mutable name resolution without changing their behavior.
ALTER FUNCTION public.posts_set_expiry() SET search_path = pg_catalog, public, private_, pg_temp;
ALTER FUNCTION public.post_owner_match(public.posts, text, bigint) SET search_path = pg_catalog, public, private_, pg_temp;
ALTER FUNCTION public.post_participant_match(public.posts, text, bigint) SET search_path = pg_catalog, public, private_, pg_temp;
ALTER FUNCTION private_.bj_date(timestamptz) SET search_path = pg_catalog, public, private_, pg_temp;
ALTER FUNCTION private_.week_range() SET search_path = pg_catalog, public, private_, pg_temp;
ALTER FUNCTION private_.actor_of(text, bigint) SET search_path = pg_catalog, public, private_, pg_temp;
ALTER FUNCTION private_.calc_heat(integer, integer, integer, integer, integer) SET search_path = pg_catalog, public, private_, pg_temp;
ALTER FUNCTION private_.gen_code() SET search_path = pg_catalog, public, private_, pg_temp;
ALTER FUNCTION private_.lazy_daily_reset() SET search_path = pg_catalog, public, private_, pg_temp;
