-- ============================================================
-- 免费板块「访问兑换码」——4 位数字，绑定账号，一张码管 7 天
--
-- 规则：
--   · 码在小程序里拿（看广告 / K 币兑换）→ 网站输入 4 位码 → 解锁对应板块
--   · 核销后写进账号名下（used_by = 注册账号 user_id），不是只存在本机
--   · 一张码 = 7 天有效期（valid_until = 核销时间 + 7 天），期间随便用
--   · 同一账号同一 scope 同时只能有一张生效中的码；过期后可再核销新码
--
-- 小程序侧常用操作：
--   生成一批： insert into public.access_code(code, scope, source)
--             values ('1234','yangmao','mini_program') on conflict do nothing;
--   看剩余：   select count(*) from public.access_code where scope='yangmao' and status='unused';
--   发给某人： update public.access_code set status='issued', issued_to='<openid>', issued_at=now()
--             where code='...' and status='unused';
--   查某人的： select * from public.access_code where issued_to='<openid>' order by issued_at desc;
--   看统计：   select * from public.v_access_code_stats;
-- ============================================================

create table if not exists public.access_code (
  code        text primary key check (code ~ '^[0-9]{4}$'),
  scope       text not null default 'all',       -- all / yangmao / promo / paperforge ...
  status      text not null default 'unused'
              check (status in ('unused', 'issued', 'used', 'revoked')),
  source      text not null default 'mini_program',
  issued_to   text,                              -- 小程序用户标识（openid），只做记录
  issued_at   timestamptz,
  used_by     text,                              -- 网站注册账号 user_id（acct.userId）—— 跟着账号走
  used_at     timestamptz,
  valid_until timestamptz,                       -- 核销后有效到什么时候（+7 天）
  note        text,
  created_at  timestamptz not null default now()
);

-- 老表补列（上一版已经建过这个表的，直接加字段）
alter table public.access_code add column if not exists valid_until timestamptz;

create index if not exists access_code_scope_idx on public.access_code (scope, status);
create index if not exists access_code_used_idx  on public.access_code (used_by, used_at);
create index if not exists access_code_issued_idx on public.access_code (issued_to);

-- 之前的「一个账号只能有一张」唯一索引作废：过期后要允许再核销新码，
-- 「同时只能一张生效」改在 RPC 里判断（因为要比较 valid_until > now()）。
drop index if exists public.access_code_one_per_user;

-- ---------- 核销：成功 → 写 used_by + used_at + valid_until = now()+7d ----------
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
begin
  if vuid is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号');
  end if;

  select * into v from public.access_code where code = btrim(p_code) for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND', 'msg', '兑换码不存在，检查一下 4 位数字');
  end if;
  if v.scope <> p_scope and v.scope <> 'all' then
    return jsonb_build_object('ok', false, 'code', 'E_SCOPE', 'msg', '这个码不适用于当前板块');
  end if;
  if v.status = 'used' then
    return jsonb_build_object('ok', false, 'code', 'E_USED', 'msg', '这个码已经被用过了');
  end if;
  if v.status = 'revoked' then
    return jsonb_build_object('ok', false, 'code', 'E_REVOKED', 'msg', '这个码已作废');
  end if;
  -- 同一账号同一 scope 还有生效中的码 → 不能叠（到期后再来换新码）
  if exists (select 1 from public.access_code
             where used_by = vuid and status = 'used'
               and (scope = v.scope or scope = 'all')
               and valid_until > now()) then
    return jsonb_build_object('ok', false, 'code', 'E_ACCOUNT_ACTIVE',
      'msg', '这个账号已经有一张生效中的码，到期后再兑换');
  end if;

  update public.access_code
     set status = 'used', used_by = vuid, used_at = now(),
         valid_until = now() + interval '7 days'
   where code = v.code;

  return jsonb_build_object('ok', true, 'scope', v.scope,
    'valid_until', to_char(now() + interval '7 days', 'YYYY-MM-DD"T"HH24:MI:SSOF'),
    'msg', '兑换成功，有效期 7 天');
end $$;

-- ---------- 查这个账号当前生效的板块（带到期时间） ----------
create or replace function public.rpc_access_status(
  p_token text default '',
  p_user_id text default null
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.actor_of(p_token, p_user_id);
  vlist jsonb;
begin
  if vuid is null then return jsonb_build_object('ok', true, 'scopes', '[]'::jsonb); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'scope', case when scope = 'all' then 'all' else scope end,
           'valid_until', valid_until) order by valid_until), '[]'::jsonb)
    into vlist
    from public.access_code
   where used_by = vuid and status = 'used' and valid_until > now();
  return jsonb_build_object('ok', true, 'scopes', vlist);
end $$;

-- ---------- 给小程序看的统计 ----------
drop view if exists public.v_access_code_stats;
create view public.v_access_code_stats as
select scope,
       count(*) filter (where status = 'unused') as unused,
       count(*) filter (where status = 'issued') as issued,
       count(*) filter (where status = 'used')   as used,
       count(*) filter (where status = 'used' and valid_until > now()) as active,
       count(*) filter (where status = 'revoked') as revoked,
       count(*)                                   as total
  from public.access_code
 group by scope;

grant select on public.v_access_code_stats to anon, authenticated;
grant execute on function public.rpc_access_redeem(text, text, text, text) to anon, authenticated;
grant execute on function public.rpc_access_status(text, text) to anon, authenticated;
