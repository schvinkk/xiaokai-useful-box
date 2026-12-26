-- Protect internal LLM quota and redemption tables from direct Data API access.
-- Backend SECURITY DEFINER RPCs and the service-role clients continue to work.
ALTER TABLE public.llm_ip_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.redeem_batch ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.redeem_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_quota ENABLE ROW LEVEL SECURITY;

-- RLS does not protect TRUNCATE, so remove all direct table privileges from API roles.
REVOKE ALL PRIVILEGES ON TABLE
  public.llm_ip_counters,
  public.redeem_batch,
  public.redeem_code,
  public.user_quota
FROM PUBLIC, anon, authenticated;

-- This rate-limit primitive is only called server-side by ai-auth using service_role.
REVOKE EXECUTE ON FUNCTION public.recharge_signup_rate(text, integer)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recharge_signup_rate(text, integer)
TO service_role;
