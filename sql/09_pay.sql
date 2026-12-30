-- ============================================================
-- 支付 / 会员（支付宝 AI 网页应用收款 · alipay.trade.page.pay）
--
-- 结构：
--   price_plan        套餐（站内唯一事实源，前端只读 rpc_plan_list）
--   orders            订单（out_trade_no 主键；pending → paid / closed / refunded）
--   user_entitlement  权益（谁、哪个板块 scope、到什么时候）
--   app_settings      pay_secret  —— Worker 调写接口用的共享密钥（不出库）
--
-- 身份口径与站内其他 RPC 一致：user_key = private_.actor_of(p_token, p_user_id)
--   账号 id 优先，其次本机设备 token。
--
-- 写接口（创建订单 / 标记支付 / 退款）都要 p_secret，只有 Worker 持有；
-- 前端只能看到 rpc_plan_list / rpc_order_get / rpc_my_orders / rpc_entitlement_get。
-- ============================================================

-- ---------- 套餐 ----------
create table if not exists public.price_plan (
  code         text primary key,
  name         text not null,
  scope        text not null default 'all',      -- all / yangmao / promo / paperforge
  price_cents  integer not null check (price_cents > 0),
  days         integer not null check (days > 0),
  subject      text not null default '',         -- 支付宝订单标题（留空用 name + 站名）
  badge        text,                             -- 角标：推荐 / 划算
  features     jsonb not null default '[]'::jsonb,
  sort_order   integer not null default 100,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ---------- 订单 ----------
create table if not exists public.orders (
  out_trade_no      text primary key,
  plan_code         text not null references public.price_plan(code),
  user_key          text not null,
  amount_cents      integer not null check (amount_cents > 0),
  subject           text not null,
  channel           text not null default 'alipay_page',
  status            text not null default 'pending'
                    check (status in ('pending', 'paid', 'closed', 'refunded', 'failed')),
  trade_no          text,                        -- 支付宝交易号
  paid_amount_cents integer,
  notify_id         text,                        -- 幂等键：支付宝通知 id
  raw               jsonb,                       -- 最近一次通知/查询关键字段（不含买家敏感信息）
  created_at        timestamptz not null default now(),
  paid_at           timestamptz,
  closed_at         timestamptz,
  refunded_at       timestamptz,
  refund_cents      integer not null default 0
);
create index if not exists orders_user_idx   on public.orders (user_key, created_at desc);
create index if not exists orders_status_idx on public.orders (status, created_at desc);
create unique index if not exists orders_notify_uidx on public.orders (notify_id) where notify_id is not null;

-- ---------- 权益 ----------
create table if not exists public.user_entitlement (
  id          bigserial primary key,
  user_key    text not null,
  scope       text not null,                     -- all / yangmao / promo / paperforge
  plan_code   text,
  order_no    text,                              -- 来自哪笔订单（手动发放为 null）
  source      text not null default 'order',     -- order / manual
  start_at    timestamptz not null default now(),
  end_at      timestamptz not null,
  refunded_at timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists user_entitlement_user_idx on public.user_entitlement (user_key, end_at desc);
create unique index if not exists user_entitlement_order_scope_uidx on public.user_entitlement (order_no, scope) where order_no is not null;

alter table public.price_plan       enable row level security;
alter table public.orders           enable row level security;
alter table public.user_entitlement enable row level security;
revoke all on table public.price_plan       from anon, authenticated;
revoke all on table public.orders           from anon, authenticated;
revoke all on table public.user_entitlement from anon, authenticated;

-- ---------- 共享密钥（只存库，Worker 用 env PAY_SECRET 对齐） ----------
insert into public.app_settings (key, value)
values ('pay_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

create or replace function private_.pay_secret_ok(p_secret text)
returns boolean language sql stable security definer set search_path = public, private_ as $$
  select coalesce(
    (select btrim(value) <> '' and btrim(value) = btrim(coalesce(p_secret, ''))
       from public.app_settings where key = 'pay_secret'),
    false)
$$;

-- ---------- 套餐列表（公开） ----------
create or replace function public.rpc_plan_list()
returns jsonb
language sql security definer set search_path = public, private_ as $$
  select jsonb_build_object('ok', true, 'plans', coalesce(jsonb_agg(jsonb_build_object(
      'code', code, 'name', name, 'scope', scope,
      'price_cents', price_cents, 'days', days,
      'badge', badge, 'features', features,
      'per_month_cents', case when days > 0 then round(price_cents::numeric / days * 30)::int else price_cents end)
    order by sort_order, price_cents), '[]'::jsonb))
  from public.price_plan
  where is_active
$$;

-- ---------- 创建订单（Worker 调） ----------
create or replace function public.rpc_order_create(
  p_secret text,
  p_plan_code text,
  p_token text default '',
  p_user_id text default null,
  p_channel text default 'alipay_page'
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.actor_of(p_token, p_user_id);
  vplan record;
  vno text;
  vsubj text;
  vtry int := 0;
begin
  if not private_.pay_secret_ok(p_secret) then
    return jsonb_build_object('ok', false, 'code', 'E_SECRET');
  end if;
  if vuid is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号');
  end if;
  select * into vplan from public.price_plan where code = btrim(p_plan_code) and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_PLAN', 'msg', '套餐不存在或已下架');
  end if;
  vsubj := coalesce(nullif(vplan.subject, ''), vplan.name || ' · 小K的小匣子');

  loop
    vtry := vtry + 1;
    vno := 'K' || to_char((now() at time zone 'Asia/Shanghai'), 'YYMMDDHH24MISS')
           || lpad((floor(random() * 10000))::int::text, 4, '0');
    begin
      insert into public.orders (out_trade_no, plan_code, user_key, amount_cents, subject, channel)
      values (vno, vplan.code, vuid, vplan.price_cents, vsubj,
              coalesce(nullif(btrim(p_channel), ''), 'alipay_page'));
      exit;
    exception when unique_violation then
      if vtry >= 5 then raise; end if;
    end;
  end loop;

  return jsonb_build_object('ok', true, 'out_trade_no', vno,
    'amount_cents', vplan.price_cents, 'subject', vsubj,
    'plan_code', vplan.code, 'days', vplan.days, 'scope', vplan.scope,
    'total_amount', to_char(vplan.price_cents / 100.0, 'FM999999990.00'));
end $$;

-- ---------- Worker 取订单（验金额用） ----------
create or replace function public.rpc_order_fetch(
  p_secret text,
  p_out_trade_no text
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare v record;
begin
  if not private_.pay_secret_ok(p_secret) then
    return jsonb_build_object('ok', false, 'code', 'E_SECRET');
  end if;
  select * into v from public.orders where out_trade_no = btrim(p_out_trade_no);
  if not found then return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND'); end if;
  return jsonb_build_object('ok', true,
    'out_trade_no', v.out_trade_no, 'plan_code', v.plan_code, 'user_key', v.user_key,
    'amount_cents', v.amount_cents, 'subject', v.subject, 'status', v.status,
    'trade_no', v.trade_no, 'paid_amount_cents', v.paid_amount_cents,
    'paid_at', v.paid_at, 'created_at', v.created_at);
end $$;

-- ---------- 标记订单状态（Worker 调：通知 / 主动查单 / 关单 / 退款） ----------
create or replace function public.rpc_order_mark(
  p_secret text,
  p_out_trade_no text,
  p_status text,
  p_trade_no text default null,
  p_paid_cents integer default null,
  p_notify_id text default null,
  p_raw jsonb default null
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  v record;
  vplan record;
  vbase timestamptz;
  vscope text;
begin
  if not private_.pay_secret_ok(p_secret) then
    return jsonb_build_object('ok', false, 'code', 'E_SECRET');
  end if;
  select * into v from public.orders where out_trade_no = btrim(p_out_trade_no) for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND'); end if;

  -- 幂等：已支付的单子再收到 paid 通知，只补齐缺失字段，不重复发权益
  if v.status = 'paid' and p_status = 'paid' then
    update public.orders
       set trade_no = coalesce(trade_no, nullif(btrim(p_trade_no), '')),
           notify_id = coalesce(notify_id, nullif(btrim(p_notify_id), '')),
           raw = coalesce(p_raw, raw)
     where out_trade_no = v.out_trade_no;
    return jsonb_build_object('ok', true, 'status', 'paid', 'already', true);
  end if;

  if p_status = 'paid' then
    if v.status <> 'pending' then
      return jsonb_build_object('ok', false, 'code', 'E_STATE', 'msg', '订单已是 ' || v.status);
    end if;
    select * into vplan from public.price_plan where code = v.plan_code;
    update public.orders
       set status = 'paid',
           trade_no = coalesce(nullif(btrim(p_trade_no), ''), trade_no),
           paid_amount_cents = coalesce(p_paid_cents, amount_cents),
           notify_id = coalesce(nullif(btrim(p_notify_id), ''), notify_id),
           paid_at = now(),
           raw = coalesce(p_raw, raw)
     where out_trade_no = v.out_trade_no;

    if not exists (select 1 from public.user_entitlement where order_no = v.out_trade_no) then
      if vplan.scope = 'all' then
        -- 会员：写 all + 各分板块，闸门按 scope 命中其中一个即可
        select max(end_at) into vbase from public.user_entitlement
         where user_key = v.user_key and scope in ('all', 'yangmao', 'promo', 'paperforge')
           and refunded_at is null and end_at > now();
        vbase := greatest(now(), coalesce(vbase, now()));
        foreach vscope in array array['all', 'yangmao', 'promo', 'paperforge'] loop
          insert into public.user_entitlement (user_key, scope, plan_code, order_no, source, start_at, end_at)
          values (v.user_key, vscope, vplan.code, v.out_trade_no, 'order', now(),
                  vbase + make_interval(days => vplan.days))
          on conflict do nothing;
        end loop;
      else
        select max(end_at) into vbase from public.user_entitlement
         where user_key = v.user_key and scope = vplan.scope
           and refunded_at is null and end_at > now();
        vbase := greatest(now(), coalesce(vbase, now()));
        insert into public.user_entitlement (user_key, scope, plan_code, order_no, source, start_at, end_at)
        values (v.user_key, vplan.scope, vplan.code, v.out_trade_no, 'order', now(),
                vbase + make_interval(days => vplan.days));
      end if;
    end if;
    return jsonb_build_object('ok', true, 'status', 'paid', 'already', false);
  end if;

  if p_status = 'closed' then
    update public.orders
       set status = 'closed', closed_at = now(), raw = coalesce(p_raw, raw)
     where out_trade_no = v.out_trade_no and status = 'pending';
    return jsonb_build_object('ok', true, 'status', 'closed');
  end if;

  if p_status = 'refunded' then
    update public.orders
       set status = 'refunded', refunded_at = now(),
           refund_cents = greatest(refund_cents, coalesce(p_paid_cents, amount_cents)),
           raw = coalesce(p_raw, raw)
     where out_trade_no = v.out_trade_no;
    update public.user_entitlement set refunded_at = now(), end_at = least(end_at, now())
     where order_no = v.out_trade_no and refunded_at is null;
    return jsonb_build_object('ok', true, 'status', 'refunded');
  end if;

  return jsonb_build_object('ok', false, 'code', 'E_STATUS', 'msg', '不支持的订单状态');
end $$;

-- ---------- 我的订单（前端） ----------
create or replace function public.rpc_my_orders(
  p_token text default '',
  p_user_id text default null,
  p_limit integer default 20
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare vuid text := private_.actor_of(p_token, p_user_id);
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH'); end if;
  return jsonb_build_object('ok', true, 'orders', coalesce((
    select jsonb_agg(jsonb_build_object(
      'out_trade_no', out_trade_no, 'plan_code', plan_code, 'amount_cents', amount_cents,
      'subject', subject, 'status', status, 'created_at', created_at, 'paid_at', paid_at)
      order by created_at desc)
    from (select * from public.orders where user_key = vuid order by created_at desc
          limit greatest(1, least(50, coalesce(p_limit, 20)))) o), '[]'::jsonb));
end $$;

-- ---------- 查单（前端 / 回跳页用） ----------
create or replace function public.rpc_order_get(
  p_out_trade_no text,
  p_token text default '',
  p_user_id text default null
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare vuid text := private_.actor_of(p_token, p_user_id); v record;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH'); end if;
  select * into v from public.orders where out_trade_no = btrim(p_out_trade_no) and user_key = vuid;
  if not found then return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND'); end if;
  return jsonb_build_object('ok', true, 'order', jsonb_build_object(
    'out_trade_no', v.out_trade_no, 'plan_code', v.plan_code, 'amount_cents', v.amount_cents,
    'subject', v.subject, 'status', v.status, 'created_at', v.created_at, 'paid_at', v.paid_at));
end $$;

-- ---------- 我的权益 ----------
create or replace function public.rpc_entitlement_get(
  p_token text default '',
  p_user_id text default null
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare vuid text := private_.actor_of(p_token, p_user_id);
begin
  if vuid is null then return jsonb_build_object('ok', true, 'scopes', '[]'::jsonb); end if;
  return jsonb_build_object('ok', true, 'scopes', coalesce((
    select jsonb_agg(jsonb_build_object(
      'scope', scope, 'valid_until', end_at, 'plan_code', plan_code, 'source', source)
      order by end_at desc)
    from (select distinct on (scope) scope, end_at, plan_code, source
            from public.user_entitlement
           where user_key = vuid and refunded_at is null and end_at > now()
           order by scope, end_at desc) e), '[]'::jsonb));
end $$;

-- ---------- 板块闸门：兑换码 + 会员权益并集 ----------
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
           'scope', scope, 'valid_until', valid_until, 'source', source) order by valid_until desc), '[]'::jsonb)
    into vlist
    from (
      select scope, valid_until, 'code'::text as source
        from public.access_code
       where used_by = vuid and status = 'used' and valid_until > now()
      union all
      select scope, end_at as valid_until, source
        from public.user_entitlement
       where user_key = vuid and refunded_at is null and end_at > now()
    ) s;
  return jsonb_build_object('ok', true, 'scopes', vlist);
end $$;

grant execute on function public.rpc_plan_list() to anon, authenticated;
grant execute on function public.rpc_order_create(text, text, text, text, text) to anon, authenticated;
grant execute on function public.rpc_order_fetch(text, text) to anon, authenticated;
grant execute on function public.rpc_order_mark(text, text, text, text, integer, text, jsonb) to anon, authenticated;
grant execute on function public.rpc_my_orders(text, text, integer) to anon, authenticated;
grant execute on function public.rpc_order_get(text, text, text) to anon, authenticated;
grant execute on function public.rpc_entitlement_get(text, text) to anon, authenticated;
grant execute on function public.rpc_access_status(text, text) to anon, authenticated;

-- ---------- 套餐种子（价格随时可在库里改） ----------
insert into public.price_plan (code, name, scope, price_cents, days, subject, badge, features, sort_order)
values
  ('vip_month', '会员月卡', 'all', 990, 30, '小K的小匣子 会员月卡（30 天）', null,
   '["羊毛广场完整清单，每日更新","全站付费板块通行","到期不自动续费"]'::jsonb, 10),
  ('vip_quarter', '会员季卡', 'all', 2590, 90, '小K的小匣子 会员季卡（90 天）', '划算',
   '["羊毛广场完整清单，每日更新","全站付费板块通行","折合每月 8.6 元"]'::jsonb, 20),
  ('yangmao_month', '羊毛广场月卡', 'yangmao', 390, 30, '羊毛广场月卡（30 天）', null,
   '["仅羊毛广场完整清单","有效期 30 天，可叠加"]'::jsonb, 30)
on conflict (code) do nothing;
