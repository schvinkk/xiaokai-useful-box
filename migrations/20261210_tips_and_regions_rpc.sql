-- ============================================================
-- 片区（地区隔离）+ 打赏
--
-- 设计说明（为什么这样做）：
--   位置是"我是谁"的第一维度。不是"校园版/普通版"那种模式开关，
--   因为开关会让人丢失上下文 —— 切一下就忘了自己刚才在看哪个地方。
--   片区是实体：示例中学、李家村、示例镇，各自有各自的服务和公告。
--   片区类型（campus/town/village）是属性，不是开关。
-- ============================================================

-- ---------- 片区：列表 ----------
create or replace function public.rpc_regions()
returns jsonb
language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object('ok', true, 'regions', coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'slug', r.slug, 'name', r.name, 'kind', r.kind,
    'city', r.city, 'district', r.district, 'notice', r.notice,
    'lat', r.center_lat, 'lng', r.center_lng, 'radius_km', r.radius_km
  ) order by r.sort_order, r.id), '[]'::jsonb))
  from public.regions r
  where r.is_active = true;
$$;

grant execute on function public.rpc_regions() to anon, authenticated;

-- ---------- 打赏项：只有管理员能增删改 ----------
-- 面向前端是"公开读"（别人要知道能打赏什么），
-- 但写操作必须走管理密码校验的 RPC。

create or replace function public.rpc_admin_tip_items(
  p_password text,
  p_region_id bigint default null
) returns jsonb
language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare
  v_hash text; v_fail int;
begin
  select v into v_hash from public.admin_secret where k = 'delete_pass';
  if v_hash is null then
    return jsonb_build_object('ok', false, 'reason', 'ADMIN_NOT_CONFIGURED');
  end if;
  select count(*) into v_fail from public.admin_attempt
   where ok = false and at > now() - interval '10 minutes';
  if v_fail >= 20 then
    return jsonb_build_object('ok', false, 'reason', 'TOO_MANY_TRIES');
  end if;
  if p_password is null or p_password = '' or v_hash <> extensions.crypt(p_password, v_hash) then
    insert into public.admin_attempt(ok) values (false);
    delete from public.admin_attempt where at < now() - interval '1 day';
    return jsonb_build_object('ok', false, 'reason', 'BAD_PASSWORD');
  end if;

  insert into public.admin_attempt(ok) values (true);
  delete from public.admin_attempt where at < now() - interval '1 day';

  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', t.id, 'region_id', t.region_id, 'title', t.title,
      'amount_cents', t.amount_cents, 'icon', t.icon,
      'description', t.description, 'is_active', t.is_active
    ) order by t.sort_order, t.id)
    from public.tip_items t
    where t.is_active
      and (p_region_id is null or t.region_id is null or t.region_id = p_region_id)
  ), '[]'::jsonb));
end;
$$;

grant execute on function public.rpc_admin_tip_items(text, bigint) to anon, authenticated;

-- ---------- 管理员增删改打赏项 ----------
create or replace function public.rpc_admin_set_tip_item(
  p_password text,
  p_id bigint default null,
  p_region_id bigint default null,
  p_title text default null,
  p_amount_cents integer default null,
  p_icon text default null,
  p_description text default null,
  p_is_active boolean default true,
  p_delete boolean default false
) returns jsonb
language plpgsql security definer set search_path to 'public', 'extensions'
as $$
declare
  v_hash text; v_fail int; v_id bigint;
begin
  select v into v_hash from public.admin_secret where k = 'delete_pass';
  if v_hash is null then
    return jsonb_build_object('ok', false, 'reason', 'ADMIN_NOT_CONFIGURED');
  end if;
  select count(*) into v_fail from public.admin_attempt
   where ok = false and at > now() - interval '10 minutes';
  if v_fail >= 20 then
    return jsonb_build_object('ok', false, 'reason', 'TOO_MANY_TRIES');
  end if;
  if p_password is null or p_password = '' or v_hash <> extensions.crypt(p_password, v_hash) then
    insert into public.admin_attempt(ok) values (false);
    delete from public.admin_attempt where at < now() - interval '1 day';
    return jsonb_build_object('ok', false, 'reason', 'BAD_PASSWORD');
  end if;
  insert into public.admin_attempt(ok) values (true);
  delete from public.admin_attempt where at < now() - interval '1 day';

  if coalesce(p_delete, false) then
    if p_id is null then
      return jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
    end if;
    delete from public.tip_items where id = p_id;
    return jsonb_build_object('ok', true, 'deleted', p_id);
  end if;

  if p_title is null or trim(p_title) = '' then
    return jsonb_build_object('ok', false, 'reason', 'BAD_TITLE');
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > 500000 then
    return jsonb_build_object('ok', false, 'reason', 'BAD_AMOUNT');
  end if;

  if p_id is null then
    insert into public.tip_items(region_id, title, amount_cents, icon, description, is_active)
    values (p_region_id, trim(p_title), p_amount_cents,
            coalesce(nullif(p_icon,''), '🎁'), nullif(p_description,''), coalesce(p_is_active, true))
    returning id into v_id;
  else
    update public.tip_items
    set region_id = p_region_id,
        title = trim(p_title),
        amount_cents = p_amount_cents,
        icon = coalesce(nullif(p_icon,''), '🎁'),
        description = nullif(p_description,''),
        is_active = coalesce(p_is_active, true)
    where id = p_id
    returning id into v_id;
    if v_id is null then
      return jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
    end if;
  end if;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

grant execute on function public.rpc_admin_set_tip_item(text, bigint, bigint, text, integer, text, text, boolean, boolean) to anon, authenticated;

-- ---------- 打赏：谁打赏了谁 ----------
-- 只有这条信息的当事人（发布方 / 已接单的接单方）能发起打赏，
-- 防止变成"随便给陌生人送钱"的通道。
create or replace function public.rpc_create_tip(
  p_tip_item_id bigint,
  p_token text,
  p_to_post_id bigint default null,
  p_note text default null
) returns jsonb
language plpgsql security definer set search_path to 'public'
as $$
declare
  it public.tip_items%rowtype;
  r public.posts%rowtype;
  v_to text;
  v_region bigint;
begin
  if p_token is null or char_length(p_token) < 8 then
    return jsonb_build_object('ok', false, 'reason', 'BAD_TOKEN');
  end if;

  select * into it from public.tip_items where id = p_tip_item_id and is_active = true;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
  end if;

  if p_to_post_id is null then
    return jsonb_build_object('ok', false, 'reason', 'BAD_TARGET');
  end if;

  select * into r from public.posts where id = p_to_post_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
  end if;

  -- 只能打赏给这条信息的对方：发布方打赏给接单方，接单方打赏给发布方
  if r.owner_token = p_token then
    v_to := r.acceptor_token;
  elsif r.acceptor_token = p_token then
    v_to := r.owner_token;
  else
    return jsonb_build_object('ok', false, 'reason', 'NOT_PARTY');
  end if;

  if v_to is null then
    -- 还没人接单，只能打赏给发布方本人（相当于给发布者加油）
    if r.owner_token = p_token then
      return jsonb_build_object('ok', false, 'reason', 'NO_TAKER');
    end if;
    v_to := r.owner_token;
  end if;

  v_region := coalesce(it.region_id, r.region_id);

  insert into public.tips(tip_item_id, region_id, from_token, to_token, to_post_id, note, amount_cents)
  values (it.id, v_region, p_token, v_to, p_to_post_id, nullif(trim(coalesce(p_note,'')),''), it.amount_cents);

  return jsonb_build_object('ok', true, 'amount_cents', it.amount_cents,
                           'title', it.title, 'icon', it.icon,
                           'to_token', v_to);
end;
$$;

grant execute on function public.rpc_create_tip(bigint, text, bigint, text) to anon, authenticated;

-- ---------- 我收到 / 我送出的打赏 ----------
create or replace function public.rpc_my_tips(p_token text)
returns jsonb
language plpgsql security definer set search_path to 'public'
as $$
declare v_rows jsonb;
begin
  if p_token is null or char_length(p_token) < 8 then
    return jsonb_build_object('ok', false, 'reason', 'BAD_TOKEN');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', tp.id, 'amount_cents', tp.amount_cents, 'title', it.title, 'icon', it.icon,
    'direction', case when tp.from_token = p_token then 'out' else 'in' end,
    'note', tp.note, 'post_id', tp.to_post_id,
    'post_title', (select title from public.posts where id = tp.to_post_id),
    'created_at', tp.created_at
  ) order by tp.created_at desc), '[]'::jsonb)
  into v_rows
  from public.tips tp
  join public.tip_items it on it.id = tp.tip_item_id
  where tp.from_token = p_token or tp.to_token = p_token;
  return jsonb_build_object('ok', true, 'tips', v_rows);
end;
$$;

grant execute on function public.rpc_my_tips(text) to anon, authenticated;

-- ---------- 某个片区收到的打赏总额（公开，用于"本片区已收到 N 元打赏"）----------
create or replace function public.rpc_region_tip_total(p_region_id bigint)
returns jsonb
language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object(
    'ok', true,
    'total_cents', coalesce((
      select sum(tp.amount_cents) from public.tips tp
      where tp.region_id = p_region_id
    ), 0),
    'count', (select count(*) from public.tips where region_id = p_region_id)
  );
$$;

grant execute on function public.rpc_region_tip_total(bigint) to anon, authenticated;

select '打赏 RPC 就绪' as status;
