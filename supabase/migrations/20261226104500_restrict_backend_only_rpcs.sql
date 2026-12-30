-- These RPCs are backend primitives. The public ai-auth Edge Function calls them
-- with the service-role client after validating the caller's API key.
REVOKE EXECUTE ON FUNCTION public.recharge_charge(bigint, bigint, numeric, text, integer, integer, integer, text, text, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.recharge_rate_limit(bigint, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.recharge_signin(bigint, numeric)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.redeem_invite_code(bigint, text)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.node_register(text, text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.node_heartbeat(text, jsonb, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.online_contributor_models()
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.posts_rate_guard()
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.posts_rate_guard_global()
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.recharge_charge(bigint, bigint, numeric, text, integer, integer, integer, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.recharge_rate_limit(bigint, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.recharge_signin(bigint, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.redeem_invite_code(bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.node_register(text, text, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.node_heartbeat(text, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_contributor_models() TO service_role;
