-- ============================================================
-- 兑换码通用化（2026-12-29）
--
-- 之前：access_code.scope 决定这张码只能在哪个板块用（yangmao 只能用羊广场）。
-- 现在：码是通用的 —— 没用过的码任何板块都能核销，**用掉之后归那个板块，别处不能再用**。
--
-- 实现要点：
--   · 去掉 scope 判断（原来的 E_SCOPE 分支删除）；
--   · 核销时把 scope 改写成「实际使用的板块」p_scope，于是 rpc_access_status、
--     权益闸门（scope='yangmao' 之类）继续照旧工作；
--   · 「同一账号同一板块只留一张生效中的码」按 p_scope 判断（原来按码的 scope 判断）。
--
-- 中转站充值走 rpc_proxy_redeem（同一张码，充 3 元余额），也是 status='used' 一次即止。
-- ============================================================

create or replace function public.rpc_access_redeem(
  p_code text,
  p_token text default '',
  p_user_id text default null,
  p_scope text default 'all'
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.actor_of(p_token, p_user_id);
  v    record;
  vscope text := coalesce(nullif(btrim(coalesce(p_scope, '')), ''), 'all');
begin
  if vuid is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号');
  end if;

  select * into v from public.access_code where code = btrim(p_code) for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND', 'msg', '兑换码不存在，检查一下 4 位数字');
  end if;
  if v.status = 'used' then
    return jsonb_build_object('ok', false, 'code', 'E_USED', 'msg', '这个码已经在别的板块用过了，一张码只能用一次');
  end if;
  if v.status = 'revoked' then
    return jsonb_build_object('ok', false, 'code', 'E_REVOKED', 'msg', '这个码已作废');
  end if;
  -- 同一账号同一板块还有生效中的码 → 不叠加（到期后再换新码）
  if exists (select 1 from public.access_code
             where used_by = vuid and status = 'used'
               and (scope = vscope or scope = 'all')
               and valid_until > now()) then
    return jsonb_build_object('ok', false, 'code', 'E_ACCOUNT_ACTIVE',
      'msg', '这个账号已经有一张生效中的码，到期后再兑换');
  end if;

  update public.access_code
     set status = 'used', scope = vscope, used_by = vuid, used_at = now(),
         valid_until = now() + interval '7 days'
   where code = v.code;

  return jsonb_build_object('ok', true, 'scope', vscope,
    'valid_until', to_char(now() + interval '7 days', 'YYYY-MM-DD"T"HH24:MI:SSOF'),
    'msg', '兑换成功，有效期 7 天');
end $$;

grant execute on function public.rpc_access_redeem(text, text, text, text) to anon, authenticated;

-- 运营视图：通用码池（不按 scope 区分，scope 现在只是「花在哪了」）
drop view if exists public.v_access_code_stats;
create view public.v_access_code_stats as
select case when status = 'unused' then 'any' else scope end as pool,
       count(*) filter (where status = 'unused') as unused,
       count(*) filter (where status = 'issued') as issued,
       count(*) filter (where status = 'used')   as used,
       count(*) filter (where status = 'used' and valid_until > now()) as active,
       count(*) filter (where status = 'revoked') as revoked,
       count(*)                                   as total
  from public.access_code
 group by 1;
grant select on public.v_access_code_stats to anon, authenticated;
