-- ============================================================
-- RPC 第一部分：登山计划（路线 seed + 小分队）
-- 所有函数 SECURITY DEFINER；身份 = 账号 id 或设备 token。
-- ============================================================

-- ---------- 路线读取（公共） ----------
create or replace function public.rpc_hk_routes()
returns jsonb language sql security definer set search_path = public, private_ as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', r.id, 'name', r.name, 'descr', r.descr, 'category', r.category,
      'tags', r.tags, 'location', r.location, 'difficulty', r.difficulty,
      'duration', r.duration, 'altitude', r.altitude, 'bestSeason', r.best_season,
      'itinerary', r.itinerary, 'gear', r.gear, 'tips', r.tips, 'coverImage', r.cover_image
    ) order by r.sort_order, r.id), '[]'::jsonb)
  from hk_routes r where r.is_active
$$;

-- ---------- 建分队 ----------
create or replace function public.rpc_hk_squad_create(
  p_name text, p_goal text default '', p_nickname text default '队长',
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vcnt int; vcode text; vi int; vsid bigint;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识，请刷新页面');
  end if;
  p_name := btrim(coalesce(p_name, ''));
  if char_length(p_name) < 1 or char_length(p_name) > 12 then
    return jsonb_build_object('ok', false, 'code', 'E_NAME', 'msg', '分队名称需 1~12 字');
  end if;
  select count(*) into vcnt from hk_squad_members m
    where coalesce(m.user_id::text, m.token) = vact;
  if vcnt >= 10 then
    return jsonb_build_object('ok', false, 'code', 'E_LIMIT', 'msg', '最多可加入 10 个小分队');
  end if;
  for vi in 1..5 loop
    vcode := private_.gen_code();
    exit when not exists (select 1 from hk_squads s where s.code = vcode);
  end loop;
  insert into hk_squads (name, goal, code, owner_token, owner_user_id)
    values (p_name, left(btrim(coalesce(p_goal, '')), 30), vcode,
            coalesce(btrim(coalesce(p_token, '')), ''), vuid)
    returning id into vsid;
  insert into hk_squad_members (squad_id, token, user_id, nickname, role)
    values (vsid, coalesce(btrim(coalesce(p_token, '')), ''), vuid,
            left(btrim(coalesce(nullif(p_nickname, ''), '队长')), 12), '队长');
  return jsonb_build_object('ok', true, 'squadId', vsid, 'code', vcode, 'name', p_name);
end $$;

-- ---------- 按邀请码加入 ----------
create or replace function public.rpc_hk_squad_join(
  p_code text, p_nickname text default '组员',
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vsq record; vcnt int; vmy int;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识，请刷新页面');
  end if;
  select * into vsq from hk_squads s where s.code = upper(btrim(coalesce(p_code, '')));
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_CODE', 'msg', '邀请码不存在，请核对');
  end if;
  if exists (select 1 from hk_squad_members m
             where m.squad_id = vsq.id and coalesce(m.user_id::text, m.token) = vact) then
    return jsonb_build_object('ok', true, 'squadId', vsq.id, 'name', vsq.name);
  end if;
  select count(*) into vmy from hk_squad_members m
    where coalesce(m.user_id::text, m.token) = vact;
  if vmy >= 10 then
    return jsonb_build_object('ok', false, 'code', 'E_LIMIT', 'msg', '最多可加入 10 个小分队');
  end if;
  select count(*) into vcnt from hk_squad_members x where x.squad_id = vsq.id;
  if vcnt >= 50 then
    return jsonb_build_object('ok', false, 'code', 'E_FULL', 'msg', '小分队已满员');
  end if;
  insert into hk_squad_members (squad_id, token, user_id, nickname, role)
    values (vsq.id, coalesce(btrim(coalesce(p_token, '')), ''), vuid,
            left(btrim(coalesce(nullif(p_nickname, ''), '组员')), 12), '组员');
  return jsonb_build_object('ok', true, 'squadId', vsq.id, 'name', vsq.name);
end $$;

-- ---------- 我加入/创建的分队列表（mine: all|owned|joined） ----------
create or replace function public.rpc_hk_squad_list(
  p_mine text default 'all', p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vout jsonb;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  select coalesce(jsonb_agg(row2.item order by row2.is_owner desc, row2.joined_at desc), '[]'::jsonb)
    into vout
  from (
    select jsonb_build_object(
      'squadId', s.id, 'name', s.name, 'goal', s.goal, 'code', s.code,
      'memberCount', (select count(*) from hk_squad_members x where x.squad_id = s.id),
      'days', greatest(1, (now()::date - s.created_at::date)),
      'isOwner', coalesce(s.owner_user_id::text, s.owner_token) = vact,
      'role', m.role,
      'joinedAt', extract(epoch from m.joined_at)::bigint * 1000
    ) as item,
    (coalesce(s.owner_user_id::text, s.owner_token) = vact) as is_owner,
    m.joined_at
    from hk_squad_members m join hk_squads s on s.id = m.squad_id
    where coalesce(m.user_id::text, m.token) = vact
      and (p_mine = 'all'
           or (p_mine = 'owned' and coalesce(s.owner_user_id::text, s.owner_token) = vact)
           or (p_mine = 'joined' and (coalesce(s.owner_user_id::text, s.owner_token) <> vact
                                      and m.role = '组员')))
  ) row2;
  return jsonb_build_object('ok', true, 'squads', vout);
end $$;

-- ---------- 分队详情：名册 + 步数排行 ----------
create or replace function public.rpc_hk_squad_rank(
  p_squad_id bigint, p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vsq record; vme int;
begin
  select * into vsq from hk_squads s where s.id = p_squad_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_GONE', 'msg', '分队不存在或已解散');
  end if;
  select count(*) into vme from hk_squad_members m
    where m.squad_id = vsq.id and coalesce(m.user_id::text, m.token) = vact;
  if vme = 0 then
    return jsonb_build_object('ok', false, 'code', 'E_GONE', 'msg', 'not_joined');
  end if;
  return jsonb_build_object(
    'ok', true,
    'rank', (
      select coalesce(jsonb_agg(row2.item order by
                 row2.ok_today desc, row2.steps desc nulls last,
                 row2.is_owner desc, row2.is_me desc, row2.joined_at asc), '[]'::jsonb)
      from (
        select jsonb_build_object(
          'token', coalesce(m2.user_id::text, m2.token),
          'nickname', m2.nickname,
          'role', m2.role,
          'steps', case when m2.steps_date = private_.bj_date() then m2.steps else null end,
          'isMe', coalesce(m2.user_id::text, m2.token) = vact
        ) as item,
        (m2.steps_date = private_.bj_date()) as ok_today,
        (m2.role = '队长') as is_owner,
        (coalesce(m2.user_id::text, m2.token) = vact) as is_me,
        m2.steps,
        m2.joined_at
        from hk_squad_members m2 where m2.squad_id = vsq.id
      ) row2),
    'squad', jsonb_build_object(
      'name', vsq.name, 'code', vsq.code, 'goal', vsq.goal,
      'days', greatest(1, (now()::date - vsq.created_at::date)),
      'memberCount', (select count(*) from hk_squad_members x where x.squad_id = vsq.id),
      'isOwner', coalesce(vsq.owner_user_id::text, vsq.owner_token) = vact)
  );
end $$;

-- ---------- 队长编辑分队 ----------
create or replace function public.rpc_hk_squad_edit(
  p_squad_id bigint, p_name text, p_goal text default '',
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vsq record;
begin
  select * into vsq from hk_squads s where s.id = p_squad_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_GONE', 'msg', '分队不存在');
  end if;
  if coalesce(vsq.owner_user_id::text, vsq.owner_token) <> vact then
    return jsonb_build_object('ok', false, 'code', 'E_NOT_OWNER', 'msg', '只有队长能修改分队资料');
  end if;
  p_name := btrim(coalesce(p_name, ''));
  if char_length(p_name) < 1 or char_length(p_name) > 12 then
    return jsonb_build_object('ok', false, 'code', 'E_NAME', 'msg', '分队名称需 1~12 字');
  end if;
  update hk_squads s set name = p_name, goal = left(btrim(coalesce(p_goal, '')), 30)
    where s.id = vsq.id;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- 成员改昵称 ----------
create or replace function public.rpc_hk_squad_nick(
  p_squad_id bigint, p_nickname text,
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  p_nickname := btrim(coalesce(p_nickname, ''));
  if char_length(p_nickname) < 1 or char_length(p_nickname) > 12 then
    return jsonb_build_object('ok', false, 'code', 'E_NICK', 'msg', '昵称需 1~12 字');
  end if;
  update hk_squad_members m set nickname = p_nickname
    where m.squad_id = p_squad_id and coalesce(m.user_id::text, m.token) = vact;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_GONE', 'msg', '你还未加入小分队');
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- 报步数（网页无微信运动：手动填写今日步数，写入我加入的全部分队） ----------
create or replace function public.rpc_hk_steps_set(
  p_steps int, p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vtoday text := private_.bj_date();
        vwk record;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  if p_steps is null or p_steps < 0 or p_steps > 200000 then
    return jsonb_build_object('ok', false, 'code', 'E_INPUT', 'msg', '步数不合法（0~20 万）');
  end if;
  select * into vwk from private_.week_range();
  update hk_squad_members m set
    steps = p_steps, steps_date = vtoday, week_steps = p_steps, week_key = vwk.wstart
    where coalesce(m.user_id::text, m.token) = vact;
  return jsonb_build_object('ok', true, 'date', vtoday);
end $$;

-- ---------- 退出（组员）/ 解散（队长） ----------
create or replace function public.rpc_hk_squad_leave(
  p_squad_id bigint, p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vsq record; vme record; vcnt int;
begin
  select * into vsq from hk_squads s where s.id = p_squad_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_GONE', 'msg', '分队不存在');
  end if;
  select * into vme from hk_squad_members m
    where m.squad_id = vsq.id and coalesce(m.user_id::text, m.token) = vact;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_GONE', 'msg', '你还未加入小分队');
  end if;
  if coalesce(vsq.owner_user_id::text, vsq.owner_token) = vact then
    delete from hk_squad_members where squad_id = vsq.id;
    delete from hk_squads where id = vsq.id;
    return jsonb_build_object('ok', true, 'dismissed', true);
  end if;
  delete from hk_squad_members where id = vme.id;
  select count(*) into vcnt from hk_squad_members where squad_id = vsq.id;
  if vcnt = 0 then
    delete from hk_squads where id = vsq.id;
  end if;
  return jsonb_build_object('ok', true, 'dismissed', false);
end $$;
