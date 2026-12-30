-- ============================================================
-- 论文查重 · 版本分层与计费（标准版 / 高级版）
--
-- 模型：
--   standard：公开学术源查重 + 本地 AIGC 启发式 + 本地规则改写 + 自建库互检 + 排版（后两项 0 元）
--   premium ： PaperPass 全库比对 / 朱雀 AIGC / BunnyScholar 改写 —— 上游未接通时仅支持预约
--
-- 计费单元：按「千字」计价（单位分），每项有最低消费。价格全部存表里（pf_sku），
-- 前端只读不写死；下单金额由服务端按 pf_sku 重算，前端算的只做预估展示。
-- 钱包：与 AI 中转站同一个 llm_users.balance。
-- ============================================================

create table if not exists public.pf_sku (
  sku             text primary key,
  tier            text not null check (tier in ('standard', 'premium')),
  item            text not null,
  label           text not null,
  unit            text not null default 'per_1k_chars',
  price_cents     integer not null default 0,
  min_charge_cents integer not null default 0,
  included        boolean not null default false,
  on_sale         boolean not null default true,
  note            text,
  sort            integer not null default 0,
  updated_at      timestamptz not null default now()
);

insert into public.pf_sku (sku, tier, item, label, unit, price_cents, min_charge_cents, included, on_sale, note, sort) values
  ('std_academic', 'standard', 'check',   '公开学术源查重', 'per_1k_chars', 80, 50, false, true, 'OpenAlex / Crossref / Semantic Scholar 题录与摘要比对，非全库查重', 10),
  ('std_aigc',     'standard', 'aigc',    'AIGC 疑似度预检', 'per_1k_chars', 40, 30, false, true, '本地可解释启发式 2.0，九类文本特征', 20),
  ('std_rewrite',  'standard', 'rewrite', '辅助改写（降重润色）', 'per_1k_chars', 120, 100, false, true, '本地规则引擎，保护引用、数字与英文术语', 30),
  ('std_library',  'standard', 'library', '自建库互检', 'free', 0, 0, true, true, '和你的项目库逐句比对，零成本，标准版免费包含', 40),
  ('std_format',   'standard', 'format',  '学校规则排版', 'free', 0, 0, true, true, '内置 dxat / generic 规则，标准版免费包含', 50),
  ('pre_paperpass','premium',  'check',   'PaperPass 全库比对', 'per_1k_chars', 280, 140, false, false, '上游未接通时不开卖', 110),
  ('pre_zhuque',   'premium',  'aigc',    '朱雀 AIGC 检测', 'per_1k_chars', 100, 60, false, false, '上游 0.16 元/千字起，第一阶段不开卖', 120),
  ('pre_bunny',    'premium',  'rewrite', 'BunnyScholar 改写', 'per_1k_chars', 250, 100, false, false, '适配知网 / 维普 / Turnitin 口径', 130),
  ('pre_wait',     'premium',  'bundle',  '高级版组合包', 'bundle', 2990, 0, false, false, '排版 + PaperPass + 朱雀 + 降重，预约后按预约价开卖', 140)
on conflict (sku) do update set
  label = excluded.label, unit = excluded.unit, price_cents = excluded.price_cents,
  min_charge_cents = excluded.min_charge_cents, included = excluded.included,
  on_sale = excluded.on_sale, note = excluded.note, sort = excluded.sort, updated_at = now();

create table if not exists public.pf_order (
  id           bigserial primary key,
  order_no     text not null unique,
  user_id      text not null,
  tier         text not null default 'standard',
  items        jsonb not null default '[]'::jsonb,
  word_count   integer not null default 0,
  amount_cents integer not null default 0,
  status       text not null default 'pending' check (status in ('pending', 'paid', 'refunded', 'cancelled')),
  paid_at      timestamptz,
  refunded_at  timestamptz,
  meta         jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);
create index if not exists pf_order_user_idx on public.pf_order (user_id, created_at desc);
create index if not exists pf_order_status_idx on public.pf_order (status, created_at desc);
revoke all on public.pf_order from anon, authenticated;

create table if not exists public.pf_waitlist (
  id         bigserial primary key,
  user_id    text,
  email      text not null default '',
  note       text,
  created_at timestamptz not null default now()
);
create unique index if not exists pf_waitlist_uniq on public.pf_waitlist (coalesce(user_id, ''), email);
revoke all on public.pf_waitlist from anon, authenticated;

create or replace function private_.pf_actor_id(p_token text, p_user_id text) returns bigint
language plpgsql stable security definer set search_path = public, private_, extensions as $$
declare v bigint := null;
begin
  if coalesce(p_token, '') like 'sk_proxy_%' then
    select k.user_id into v from public.llm_api_keys k
     where k.key_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') and k.is_active limit 1;
    if v is not null then return v; end if;
  end if;
  if coalesce(p_user_id, '') ~ '^[0-9]+$' then return btrim(p_user_id)::bigint; end if;
  return null;
end $$;

create or replace function public.rpc_pf_pricing() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'ok', true,
    'tiers', jsonb_build_array(
      jsonb_build_object('key', 'standard', 'label', '标准版', 'live', true,
        'tagline', '零成本引擎 · 当天可用', 'desc', '公开学术源查重 + AIGC 预检 + 辅助改写 + 自建库互检 + 排版'),
      jsonb_build_object('key', 'premium', 'label', '高级版', 'live', false,
        'tagline', '付费上游 · 预约中', 'desc', 'PaperPass 全库 + 朱雀 AIGC + BunnyScholar 改写')
    ),
    'skus', coalesce((select jsonb_agg(jsonb_build_object(
        'sku', s.sku, 'tier', s.tier, 'item', s.item, 'label', s.label, 'unit', s.unit,
        'priceCents', s.price_cents, 'minChargeCents', s.min_charge_cents,
        'included', s.included, 'onSale', s.on_sale, 'note', s.note) order by s.sort)
      from public.pf_sku s), '[]'::jsonb),
    'waitlistCount', (select count(*) from public.pf_waitlist)
  );
$$;
grant execute on function public.rpc_pf_pricing() to anon, authenticated;

create or replace function public.rpc_pf_quote(
  p_tier text default 'standard',
  p_items text[] default array['std_academic'],
  p_word_count integer default 0
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  vk integer := greatest(1, ceil(coalesce(p_word_count, 0) / 1000.0)::integer);
  vlines jsonb := '[]'::jsonb;
  vtotal integer := 0;
  s record;
  vamt integer;
begin
  for s in select * from public.pf_sku where sku = any(p_items) and tier = coalesce(p_tier, 'standard') order by sort loop
    if s.unit = 'bundle' then
      vamt := s.price_cents;
    elsif s.unit = 'free' or s.included then
      vamt := 0;
    else
      vamt := greatest(s.min_charge_cents, s.price_cents * vk);
    end if;
    vlines := vlines || jsonb_build_object(
      'sku', s.sku, 'label', s.label, 'chars', coalesce(p_word_count, 0),
      'priceCents', s.price_cents, 'amountCents', vamt, 'included', s.included, 'onSale', s.on_sale);
    vtotal := vtotal + vamt;
  end loop;

  return jsonb_build_object('ok', true, 'tier', coalesce(p_tier, 'standard'),
    'wordCount', coalesce(p_word_count, 0), 'thousandChars', vk,
    'lines', vlines, 'totalCents', vtotal);
end $$;
grant execute on function public.rpc_pf_quote(text, text[], integer) to anon, authenticated;

create or replace function public.rpc_pf_order_create(
  p_token text default '',
  p_user_id text default '',
  p_tier text default 'standard',
  p_items text[] default array['std_academic'],
  p_word_count integer default 0,
  p_meta jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid bigint := private_.pf_actor_id(p_token, p_user_id);
  vuid_txt text;
  vq jsonb;
  vno text;
  vid bigint;
  vnotsale text;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录小K账号'); end if;
  vuid_txt := vuid::text;

  select string_agg(label, '、') into vnotsale
    from public.pf_sku where sku = any(p_items) and tier = p_tier and not on_sale;
  if vnotsale is not null then
    return jsonb_build_object('ok', false, 'code', 'E_NOT_ON_SALE',
      'msg', vnotsale || ' 还没开卖，先预约高级版');
  end if;

  vq := public.rpc_pf_quote(p_tier, p_items, p_word_count);
  if jsonb_array_length(vq->'lines') = 0 then
    return jsonb_build_object('ok', false, 'code', 'E_EMPTY', 'msg', '没有选检测项');
  end if;

  vno := 'PF' || to_char(now() at time zone 'Asia/Shanghai', 'YYMMDD') ||
         upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));

  insert into public.pf_order(order_no, user_id, tier, items, word_count, amount_cents, meta)
  values (vno, vuid_txt, p_tier, vq->'lines', coalesce(p_word_count, 0), (vq->>'totalCents')::int, coalesce(p_meta, '{}'::jsonb))
  returning id into vid;

  return jsonb_build_object('ok', true, 'orderNo', vno, 'orderId', vid,
    'amountCents', (vq->>'totalCents')::int, 'quote', vq);
end $$;
grant execute on function public.rpc_pf_order_create(text, text, text, text[], integer, jsonb) to anon, authenticated;

create or replace function public.rpc_pf_order_pay(
  p_token text default '',
  p_user_id text default '',
  p_order_no text default ''
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid bigint := private_.pf_actor_id(p_token, p_user_id);
  v   public.pf_order%rowtype;
  vbal numeric;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录小K账号'); end if;

  select * into v from public.pf_order where order_no = btrim(coalesce(p_order_no, '')) and user_id = vuid::text for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND', 'msg', '订单不存在'); end if;
  if v.status = 'paid' then
    return jsonb_build_object('ok', true, 'alreadyPaid', true, 'orderNo', v.order_no, 'amountCents', v.amount_cents,
      'balance', (select balance from public.llm_users where id = vuid));
  end if;
  if v.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'E_STATE', 'msg', '订单状态是 ' || v.status || '，不能支付');
  end if;

  if v.amount_cents > 0 then
    update public.llm_users set balance = balance - (v.amount_cents / 100.0)
     where id = vuid and balance >= (v.amount_cents / 100.0)
    returning balance into vbal;
    if vbal is null then
      return jsonb_build_object('ok', false, 'code', 'E_BALANCE', 'msg', '余额不足，先去「AI 中转站」用兑换码充点余额',
        'needCents', v.amount_cents,
        'balance', (select balance from public.llm_users where id = vuid));
    end if;
  else
    select balance into vbal from public.llm_users where id = vuid;
  end if;

  update public.pf_order set status = 'paid', paid_at = now() where id = v.id;
  return jsonb_build_object('ok', true, 'orderNo', v.order_no, 'amountCents', v.amount_cents,
    'balance', vbal, 'msg', '已支付 ' || to_char(v.amount_cents / 100.0, 'FM999990.00') || ' 元');
end $$;
grant execute on function public.rpc_pf_order_pay(text, text, text) to anon, authenticated;

create or replace function public.rpc_pf_waitlist_add(
  p_token text default '',
  p_user_id text default '',
  p_email text default '',
  p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := private_.pf_actor_id(p_token, p_user_id);
        vmail text := lower(btrim(coalesce(p_email, '')));
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录小K账号'); end if;
  if vmail <> '' and vmail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    return jsonb_build_object('ok', false, 'code', 'E_EMAIL', 'msg', '邮箱格式不对');
  end if;
  insert into public.pf_waitlist(user_id, email, note)
  values (vuid::text, vmail, left(coalesce(p_note, ''), 200))
  on conflict (coalesce(user_id, ''), email) do nothing;
  return jsonb_build_object('ok', true, 'waitlistCount', (select count(*) from public.pf_waitlist));
end $$;
grant execute on function public.rpc_pf_waitlist_add(text, text, text, text) to anon, authenticated;

-- 钱包余额（与 AI 中转站同一余额）
create or replace function public.rpc_pf_wallet(
  p_token text default '',
  p_user_id text default ''
) returns jsonb
language plpgsql stable security definer set search_path = public, private_ as $$
declare vuid bigint := private_.pf_actor_id(p_token, p_user_id);
        vbal numeric;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录小K账号'); end if;
  select balance into vbal from public.llm_users where id = vuid;
  return jsonb_build_object('ok', true, 'balance', coalesce(vbal, 0),
    'orders', (select count(*) from public.pf_order where user_id = vuid::text and status = 'paid'));
end $$;
grant execute on function public.rpc_pf_wallet(text, text) to anon, authenticated;
