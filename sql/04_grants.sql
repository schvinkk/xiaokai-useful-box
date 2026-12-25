-- ============================================================
-- 授权与收尾：anon/authenticated 可执行全部 rpc_disc_* / rpc_hk_*
-- ============================================================
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (p.proname like 'rpc_disc_%' or p.proname like 'rpc_hk_%'
           or p.proname like 'rpc_redeem_%' or p.proname like 'rpc_quota_%')
  loop
    execute format('grant execute on function %s to anon, authenticated', r.fn);
  end loop;
end $$;

grant usage on schema private_ to postgres;
