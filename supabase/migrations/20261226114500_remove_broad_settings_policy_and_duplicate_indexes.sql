-- Remove the legacy unrestricted SELECT policy. The allow-listed public-read policy remains.
DROP POLICY IF EXISTS settings_select ON public.app_settings;

-- Keep one unique index on post_acceptances.post_id; the other two are redundant.
DROP INDEX IF EXISTS public.pa_one_per_post_idx;
DROP INDEX IF EXISTS public.post_acceptances_post_id_idx;
