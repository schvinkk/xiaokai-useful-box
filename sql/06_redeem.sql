-- ============================================================
-- 兑换码 + 付费额度（网站侧核销）
--
-- 钱在小程序里用 K 币买兑换码，网站只负责核销与记账 ——
-- 站点没有备案，不能在网站上直接收款。
-- 额度绑设备 token（不绑账号）：换设备不跟随，但天然杜绝
-- 「把码核销到别人名下」这类盗用。
-- 执行方式：Supabase SQL Editor 或 Management API 分段执行。
-- ============================================================

-- ---------- 表 ----------

-- 批次：一次生成一批码，便于按批次对账与限额
create table if not exists public.redeem_batch (
  id          uuid primary key default gen_random_uuid(),
  product     text not null,             -- rewrite_1k / rewrite_6k / exam_pack
  quota       int  not null,             -- 每张码兑换到的次数
  amount      int  not null,
  issued      int  not null default 0,
  created_at  timestamptz not null default now()
);

-- 码：只存哈希，明文只在生成时返回一次
create table if not exists public.redeem_code (
  id          uuid primary key default gen_random_uuid(),
  batch_id    uuid references public.redeem_batch(id),
  code_hash   text not null unique,
  product     text not null,
  quota       int  not null,
  status      text not null default 'unused',   -- unused / used / revoked
  expires_at  timestamptz not null,
  used_by     text,          -- 核销时写；未用的码是空的，别设 NOT NULL
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
-- 老库补一刀：之前 used_by 是 NOT NULL，生成码时不写它会直接失败
alter table public.redeem_code alter column used_by drop not null;
create index if not exists redeem_code_open_idx on public.redeem_code (status, expires_at);
create index if not exists redeem_code_used_idx on public.redeem_code (used_by, used_at);

-- 额度：可用次数 + 每日免费试改次数 + 每日兑换次数计数
create table if not exists public.user_quota (
  actor       text primary key,           -- 设备 token
  quota       int  not null default 0,
  free_day    text,
  free_used   int  not null default 0,
  redeem_day  text,
  redeem_cnt  int  not null default 0,
  updated_at  timestamptz not null default now()
);

-- ---------- 查额度 ----------
create or replace function public.rpc_quota_get(p_token text default '')
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vact text := private_.actor_of(p_token, null);
        vq record;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  select * into vq from public.user_quota where actor = vact;
  if not found then
    return jsonb_build_object('ok', true, 'quota', 0, 'freeUsed', 0, 'freeLeft', 1);
  end if;
  return jsonb_build_object('ok', true, 'quota', vq.quota,
    'freeUsed', case when vq.free_day = private_.bj_date() then vq.free_used else 0 end,
    'freeLeft',  case when vq.free_day = private_.bj_date() then 0 else 1 end);
end $$;

-- ---------- 扣次数（付费功能用一次调一次） ----------
create or replace function public.rpc_quota_consume(p_amount int default 1, p_token text default '')
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vact text := private_.actor_of(p_token, null);
        vleft int;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'code', 'E_ARG', 'msg', '扣减数量不合法');
  end if;
  insert into public.user_quota (actor, quota) values (vact, 0) on conflict (actor) do nothing;
  -- 条件写在 where 里：并发下只有余额够的那条能命中，天然原子
  update public.user_quota set quota = quota - p_amount, updated_at = now()
   where actor = vact and quota >= p_amount
   returning quota into vleft;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_NOQUOTA', 'msg', '次数不够了，先用兑换码充值');
  end if;
  return jsonb_build_object('ok', true, 'quota', vleft);
end $$;

-- ---------- 免费试改：每设备每天 1 次 ----------
create or replace function public.rpc_quota_use_free(p_token text default '')
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vact text := private_.actor_of(p_token, null);
        vused int;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  insert into public.user_quota (actor, quota, free_day, free_used)
  values (vact, 0, private_.bj_date(), 1)
  on conflict (actor) do update
    set free_used = case when public.user_quota.free_day = private_.bj_date()
                          then public.user_quota.free_used + 1 else 1 end,
        free_day = private_.bj_date(),
        updated_at = now()
    where public.user_quota.free_day is distinct from private_.bj_date()
       or public.user_quota.free_used < 1
  returning free_used into vused;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_FREE_DAILY', 'msg', '今天的免费试改已经用过了');
  end if;
  return jsonb_build_object('ok', true, 'freeUsed', vused);
end $$;

-- ---------- 核销兑换码 ----------
create or replace function public.rpc_redeem_apply(p_code text, p_token text default '')
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vact text := private_.actor_of(p_token, null);
        vhash text;
        vrow public.redeem_code%rowtype;
        vtoday text := private_.bj_date();
        vcnt int; vday text; vquota int;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  -- 规范化：去分隔符、转大写，和生成端同一套口径
  vhash := encode(sha256(convert_to(
    upper(regexp_replace(btrim(coalesce(p_code, '')), '[^A-Za-z0-9]', '', 'g')), 'UTF8')), 'hex');
  select redeem_cnt, redeem_day into vcnt, vday from public.user_quota where actor = vact;
  if vday = vtoday and coalesce(vcnt, 0) >= 3 then
    return jsonb_build_object('ok', false, 'code', 'E_DAILY', 'msg', '今天兑换次数用完了，明天再来');
  end if;
  -- 原子领取：只有 status='unused' 的一行能被这条 UPDATE 命中，一码只能用一次
  update public.redeem_code
     set status = 'used', used_by = vact, used_at = now()
   where code_hash = vhash and status = 'unused' and expires_at > now()
   returning * into vrow;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_INVALID', 'msg', '兑换码无效、已被使用或已过期');
  end if;
  insert into public.user_quota (actor, quota, redeem_day, redeem_cnt)
  values (vact, vrow.quota, vtoday, 1)
  on conflict (actor) do update
    set quota = public.user_quota.quota + excluded.quota,
        redeem_cnt = case when public.user_quota.redeem_day = vtoday
                          then public.user_quota.redeem_cnt + 1 else 1 end,
        redeem_day = vtoday,
        updated_at = now()
  returning quota into vquota;
  return jsonb_build_object('ok', true, 'quota', vquota, 'added', vrow.quota, 'product', vrow.product);
end $$;

-- ---------- 生成一批码（只给服务端：小程序侧用 K 币买码后调用） ----------
create or replace function public.svc_redeem_gen(
  p_product text, p_quota int, p_amount int, p_days int default 30)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vcodes text[] := '{}';
        vbid uuid; vcode text; vh text;
        vchars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        i int; j int;
begin
  if current_user <> 'postgres'
     and coalesce(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role' <> 'service_role' then
    return jsonb_build_object('ok', false, 'code', 'E_FORBIDDEN', 'msg', '只有服务端可以生成兑换码');
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 500
     or p_quota is null or p_quota <= 0 or p_days is null or p_days <= 0 then
    return jsonb_build_object('ok', false, 'code', 'E_ARG', 'msg', '参数不合法');
  end if;
  insert into public.redeem_batch (product, quota, amount) values (p_product, p_quota, p_amount) returning id into vbid;
  for i in 1..p_amount loop
    vcode := '';
    for j in 1..8 loop
      vcode := vcode || substr(vchars, floor(random() * 32)::int + 1, 1);
    end loop;
    vh := encode(sha256(convert_to(vcode, 'UTF8')), 'hex');
    insert into public.redeem_code (batch_id, code_hash, product, quota, expires_at)
    values (vbid, vh, p_product, p_quota, now() + make_interval(days => p_days));
    vcodes := array_append(vcodes, vcode);
  end loop;
  update public.redeem_batch set issued = p_amount where id = vbid;
  -- 明文只在这里出现一次；库里只有哈希
  return jsonb_build_object('ok', true, 'batch_id', vbid, 'codes', vcodes);
end $$;
revoke execute on function public.svc_redeem_gen(text, int, int, int) from public, anon, authenticated;
-- 显式给 service_role：不能只靠 postgres 的角色继承，换环境（新项目/新角色）就 403 了
grant execute on function public.svc_redeem_gen(text, int, int, int) to service_role;

-- ---------- 退款：AI 调用失败时把次数还回去（只给服务端） ----------
create or replace function public.svc_quota_refund(p_token text, p_amount int default 1)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vact text := private_.actor_of(p_token, null);
        vq int;
begin
  if current_user <> 'postgres'
     and coalesce(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role' <> 'service_role' then
    return jsonb_build_object('ok', false, 'code', 'E_FORBIDDEN', 'msg', '只有服务端可以退款');
  end if;
  if vact is null or p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'code', 'E_ARG', 'msg', '参数不合法');
  end if;
  update public.user_quota set quota = quota + p_amount, updated_at = now()
   where actor = vact returning quota into vq;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_NOQUOTA', 'msg', '没有可退的额度');
  end if;
  return jsonb_build_object('ok', true, 'quota', vq);
end $$;
revoke execute on function public.svc_quota_refund(text, int) from public, anon, authenticated;
grant execute on function public.svc_quota_refund(text, int) to service_role;
