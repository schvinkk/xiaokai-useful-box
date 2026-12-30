-- Add the same shared brute-force throttle used by the other admin RPCs.
-- Keep these endpoints public because the site's admin panel calls them with the password.
CREATE OR REPLACE FUNCTION public.rpc_admin_list_promo(p_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $function$
DECLARE
  v_hash text;
  v_fail int;
BEGIN
  SELECT v INTO v_hash FROM public.admin_secret WHERE k = 'delete_pass';
  IF v_hash IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'ADMIN_NOT_CONFIGURED');
  END IF;

  SELECT count(*) INTO v_fail
  FROM public.admin_attempt
  WHERE ok = false AND at > now() - interval '10 minutes';
  IF v_fail >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'TOO_MANY_TRIES');
  END IF;

  IF p_password IS NULL OR p_password = '' OR v_hash <> extensions.crypt(p_password, v_hash) THEN
    INSERT INTO public.admin_attempt(ok) VALUES (false);
    DELETE FROM public.admin_attempt WHERE at < now() - interval '1 day';
    RETURN jsonb_build_object('ok', false, 'reason', 'BAD_PASSWORD');
  END IF;

  INSERT INTO public.admin_attempt(ok) VALUES (true);
  DELETE FROM public.admin_attempt WHERE at < now() - interval '1 day';

  RETURN jsonb_build_object('ok', true, 'items',
    coalesce((SELECT jsonb_agg(to_json(pi) ORDER BY pi.is_active DESC, pi.sort_order, pi.id)
              FROM public.promo_items pi), '[]'::jsonb));
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_admin_promo_stats(p_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $function$
DECLARE
  v_hash text;
  v_fail int;
BEGIN
  SELECT v INTO v_hash FROM public.admin_secret WHERE k = 'delete_pass';
  IF v_hash IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'ADMIN_NOT_CONFIGURED');
  END IF;

  SELECT count(*) INTO v_fail
  FROM public.admin_attempt
  WHERE ok = false AND at > now() - interval '10 minutes';
  IF v_fail >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'TOO_MANY_TRIES');
  END IF;

  IF p_password IS NULL OR p_password = '' OR v_hash <> extensions.crypt(p_password, v_hash) THEN
    INSERT INTO public.admin_attempt(ok) VALUES (false);
    DELETE FROM public.admin_attempt WHERE at < now() - interval '1 day';
    RETURN jsonb_build_object('ok', false, 'reason', 'BAD_PASSWORD');
  END IF;

  INSERT INTO public.admin_attempt(ok) VALUES (true);
  DELETE FROM public.admin_attempt WHERE at < now() - interval '1 day';

  RETURN jsonb_build_object(
    'ok', true,
    'total_items',   (SELECT count(*) FROM public.promo_items),
    'active_items',  (SELECT count(*) FROM public.promo_items
                       WHERE is_active AND (expire_at IS NULL OR expire_at > now())),
    'expired_items', (SELECT count(*) FROM public.promo_items
                       WHERE expire_at IS NOT NULL AND expire_at <= now()),
    'events_7d',     (SELECT count(*) FROM public.promo_events
                       WHERE created_at > now() - interval '7 days'),
    'by_action_7d',  (SELECT coalesce(jsonb_object_agg(action, c), '{}'::jsonb)
                        FROM (SELECT action, count(*) c FROM public.promo_events
                               WHERE created_at > now() - interval '7 days'
                               GROUP BY action) s),
    'by_item_7d',    (SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb
                          ORDER BY x.c_copy + x.c_open DESC), '[]'::jsonb)
                        FROM public.promo_items pi
                        LEFT JOIN LATERAL (
                          SELECT pi.id, pi.title,
                                 count(*) FILTER (WHERE e.action = 'copy') c_copy,
                                 count(*) FILTER (WHERE e.action = 'open') c_open
                            FROM public.promo_events e
                           WHERE e.promo_id = pi.id
                             AND e.created_at > now() - interval '7 days'
                        ) x ON true)
  );
END;
$function$;
