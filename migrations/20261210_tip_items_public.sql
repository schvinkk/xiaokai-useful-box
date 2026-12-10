-- 公开读打赏项（不含密码）：用户要能看到"可以打赏什么"才能打赏。
-- 写操作（增删改）仍然只有管理员能做，见 rpc_admin_set_tip_item。
create or replace function public.rpc_tip_items_public(p_region_id bigint default null)
returns jsonb
language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', t.id, 'region_id', t.region_id, 'title', t.title,
      'amount_cents', t.amount_cents, 'icon', t.icon,
      'description', t.description
    ) order by t.sort_order, t.id)
    from public.tip_items t
    where t.is_active
      and (p_region_id is null or t.region_id is null or t.region_id = p_region_id)
  ), '[]'::jsonb));
$$;

grant execute on function public.rpc_tip_items_public(bigint) to anon, authenticated;

select '公开打赏项 RPC 就绪' as status;
