-- ============================================================
-- AI 中转站 · 兑换码充值（1 张 4 位码 = 3 元额度）
--
-- 兑换码规则（全站统一）：**码是通用的**——
--   · 没用过的码，在哪个板块都能用（羊毛广场 / 论文查重 / 中转站充值 …）；
--   · 一旦在某个板块用掉（status='used'），它就归那个板块了，别处再用报「已经在别的板块用过了」；
--   · 所以 scope 列的含义变成「这张码花在哪了」，没用过的码的 scope 只是入库时的标签，不参与判断。
--
-- 余额写在 public.llm_users.balance（与每日签到 recharge_signin 同一个字段）。
-- 防爆破：4 位码只有 1 万种组合 → 按账号限失败次数（近 1 小时 10 次）+ Worker 按 IP 限流。
-- ============================================================

alter table public.access_code add column if not exists amount numeric;   -- 充值面额（元）；为空按 3 元

create table if not exists public.proxy_redeem_log (
  id         bigserial primary key,
  user_id    bigint,
  code_mask  text not null default '',      -- 只记后两位，避免日志里全码泄露
  ok         boolean not null default false,
  reason     text,
  created_at timestamptz not null default now()
);
create index if not exists proxy_redeem_log_user_idx on public.proxy_redeem_log (user_id, created_at desc);
revoke all on public.proxy_redeem_log from anon, authenticated;

-- ------------------------------------------------------------
-- 核销：把任意一张没用过的 4 位码换成余额
-- ------------------------------------------------------------
create or replace function public.rpc_proxy_redeem(
  p_code text default '',
  p_token text default '',
  p_user_id text default ''
) returns jsonb
language plpgsql security definer set search_path = public, private_, extensions as $$
declare
  vcode text := btrim(coalesce(p_code, ''));
  vuid bigint := null;
  vrow public.access_code%rowtype;
  vamount numeric := 3.0;
  vbalance numeric;
  vfail int;
begin
  -- 身份：优先用 sk_proxy_ Key 反查账号（与 rpc_pf_* 同一口径），否则用前端报的账号 id
  if coalesce(p_token, '') like 'sk_proxy_%' then
    select k.user_id into vuid
      from public.llm_api_keys k
     where k.key_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
       and k.is_active
     limit 1;
  end if;
  if vuid is null and coalesce(p_user_id, '') ~ '^[0-9]+$' then
    vuid := btrim(p_user_id)::bigint;
  end if;
  if vuid is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录中转站账号');
  end if;

  if vcode !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'code', 'E_FORMAT', 'msg', '兑换码是 4 位数字');
  end if;

  -- 防爆破：近 1 小时失败 10 次就先冷静一下
  select count(*) into vfail from public.proxy_redeem_log
   where user_id = vuid and ok = false and created_at > now() - interval '1 hour';
  if vfail >= 10 then
    return jsonb_build_object('ok', false, 'code', 'E_RATE', 'msg', '失败次数太多，休息一小时后再试');
  end if;

  select * into vrow from public.access_code where code = vcode for update;
  if not found then
    insert into public.proxy_redeem_log(user_id, code_mask, ok, reason) values (vuid, right(vcode, 2), false, 'not_found');
    return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND', 'msg', '兑换码不存在，检查一下 4 位数字');
  end if;

  if vrow.status = 'used' then
    insert into public.proxy_redeem_log(user_id, code_mask, ok, reason) values (vuid, right(vcode, 2), false, 'used');
    return jsonb_build_object('ok', false, 'code', 'E_USED', 'msg', '这个码已经在别的板块用过了，一张码只能用一次');
  end if;

  if vrow.status = 'revoked' then
    return jsonb_build_object('ok', false, 'code', 'E_REVOKED', 'msg', '这个码已作废');
  end if;

  -- 面额：默认 3 元，单张最多 100 元
  vamount := least(100, greatest(0.01, coalesce(nullif(vrow.amount, 0), 3.0)));

  update public.llm_users set balance = balance + vamount where id = vuid returning balance into vbalance;
  if vbalance is null then
    return jsonb_build_object('ok', false, 'code', 'E_NOUSER', 'msg', '账号不存在，重新登录一下');
  end if;

  update public.access_code
     set status = 'used', scope = 'proxy', used_by = vuid::text, used_at = now(), valid_until = now()
   where code = vcode;

  insert into public.proxy_redeem_log(user_id, code_mask, ok, reason) values (vuid, right(vcode, 2), true, 'credit');

  return jsonb_build_object('ok', true, 'amount', vamount, 'balance', vbalance,
    'msg', '充值成功，到账 ' || to_char(vamount, 'FM999990.00') || ' 元');
end $$;

grant execute on function public.rpc_proxy_redeem(text, text, text) to anon, authenticated;

-- ------------------------------------------------------------
-- 发码：给小程序/运营用（只给 service_role，网站侧拿不到）
-- 用法：select * from public.svc_proxy_code_gen(300, 3.00);
-- 发的码也是通用码，只是带上 3 元面额，在中转站充值时按面额入账。
-- ------------------------------------------------------------
create or replace function public.svc_proxy_code_gen(p_count integer default 100, p_amount numeric default 3.0)
returns table(code text, amount numeric)
language plpgsql security definer set search_path = public as $$
declare
  v_inserted int := 0;
  v_try int := 0;
  v_code text;
begin
  while v_inserted < p_count and v_try < p_count * 30 loop
    v_try := v_try + 1;
    v_code := lpad((floor(random() * 10000))::int::text, 4, '0');
    begin
      insert into public.access_code(code, scope, source, status, amount, note)
      values (v_code, 'proxy', 'mini_program', 'unused', coalesce(p_amount, 3.0), '通用兑换码（中转站按面额充值）');
      v_inserted := v_inserted + 1;
    exception when unique_violation then
      -- 与已存在的码撞了，换一个
    end;
  end loop;
  return query select c.code, c.amount from public.access_code c where c.scope = 'proxy' and c.status = 'unused'
    order by c.created_at desc limit p_count;
end $$;

revoke all on function public.svc_proxy_code_gen(integer, numeric) from public, anon, authenticated;

drop view if exists public.v_proxy_code_stats;
create view public.v_proxy_code_stats as
select status, count(*) as codes, coalesce(sum(amount), 0) as face_value
  from public.access_code where scope = 'proxy' group by 1;
