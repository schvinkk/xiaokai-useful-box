-- Password hashing helpers are only used inside the ai-auth Edge Function.
-- Keep execution server-side; browser clients must never call these RPCs directly.
REVOKE EXECUTE ON FUNCTION public.ai_bcrypt_hash(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ai_bcrypt_verify(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_bcrypt_hash(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_bcrypt_verify(text, text) TO service_role;
