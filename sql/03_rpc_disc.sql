-- ============================================================
-- RPC 第二部分：体验广场
-- ============================================================

-- ---------- 确保用户存在（注册送 40 分 = 10 K币） ----------
create or replace function private_.ensure_user(p_token text, p_uid bigint)
returns public.disc_users language plpgsql security definer set search_path = public, private_ as $$
declare vact text := private_.actor_of(p_token, p_uid);
        vu public.disc_users;
begin
  select * into vu from disc_users d where coalesce(d.user_id::text, d.token) = vact limit 1;
  if found then return vu; end if;
  insert into disc_users (token, user_id, name)
    values (coalesce(btrim(coalesce(p_token, '')), 'anon'), p_uid, '网友')
  on conflict (token) do update set user_id = coalesce(excluded.user_id, disc_users.user_id);
  select * into vu from disc_users d where coalesce(d.user_id::text, d.token) = vact limit 1;
  if vu is null then
    insert into disc_users (token, user_id, name)
      values ('tk' || md5(random()::text || clock_timestamp()::text), p_uid, '网友')
      returning * into vu;
  end if;
  return vu;
end $$;

-- ---------- 广场列表（tab: rec|new|exp） ----------
create or replace function public.rpc_disc_list(
  p_tab text default 'rec', p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vout jsonb;
begin
  perform private_.lazy_daily_reset();
  select coalesce(jsonb_agg(row2.item order by
      case when p_tab = 'new' then row2.created_ms end desc nulls last,
      case when p_tab = 'exp' then row2.vc end desc nulls last,
      row2.heat desc nulls last, row2.id desc), '[]'::jsonb)
  into vout
  from (
    select jsonb_build_object(
      'id', p.id, 'name', p.name, 'link', p.link, 'category', p.category,
      'intro', p.intro, 'hasAd', p.has_ad, 'dailyCap', p.daily_cap, 'dailyKCap', p.daily_kcap,
      'visitCount', p.visit_count, 'avgStay', p.avg_stay, 'likeCount', p.like_count,
      'heat', p.heat, 'returnRate', p.return_rate,
      'mine', coalesce(p.owner_user_id::text, p.owner_token) = vact,
      'createdAt', extract(epoch from p.created_at)::bigint * 1000
    ) as item,
    p.id, p.visit_count as vc, p.heat,
    extract(epoch from p.created_at)::bigint * 1000 as created_ms
    from disc_projects p
    where p.status = 'live'
  ) row2;
  return jsonb_build_object('ok', true, 'list', vout);
end $$;

-- ---------- 收录 ----------
create or replace function public.rpc_disc_submit(
  p_name text, p_link text, p_category text default 'tool_eff',
  p_intro text default '', p_has_ad boolean default false,
  p_daily_cap int default 3, p_daily_kcap int default 30,
  p_inviter text default '',
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vme disc_users; vcnt int; vheat int; vnewid bigint; vintro text; vinviter text;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  perform private_.lazy_daily_reset();
  p_name := btrim(coalesce(p_name, ''));
  p_link := btrim(coalesce(p_link, ''));
  if char_length(p_name) < 2 or char_length(p_name) > 40 then
    return jsonb_build_object('ok', false, 'code', 'E_NAME', 'msg', '名称需 2~40 字');
  end if;
  if p_link !~* '^https?://\S+$' then
    return jsonb_build_object('ok', false, 'code', 'E_LINK', 'msg', '请粘贴完整的项目链接（http/https 开头）');
  end if;
  if p_category not in ('tool_eff','indie_gem','daily_life','fun_relax','study_prep','tech_exp','design_creative','minimal_open') then
    return jsonb_build_object('ok', false, 'code', 'E_NAME', 'msg', '请选择有效分类');
  end if;
  vintro := btrim(coalesce(p_intro, ''));
  if char_length(vintro) < 2 or char_length(vintro) > 80 then
    return jsonb_build_object('ok', false, 'code', 'E_INTRO', 'msg', '简介需 2~80 字');
  end if;
  if exists (select 1 from disc_projects d where d.link = p_link and d.status <> 'paused') then
    return jsonb_build_object('ok', false, 'code', 'E_LINK_TAKEN', 'msg', '该链接已被收录');
  end if;
  select * into vme from private_.ensure_user(p_token, vuid);
  select count(*) into vcnt from disc_projects d
    where coalesce(d.owner_user_id::text, d.owner_token) = vact and d.status <> 'paused';
  if vcnt >= 5 then
    return jsonb_build_object('ok', false, 'code', 'E_LIMIT', 'msg', '最多收录 5 个，先删除或暂停一个');
  end if;
  vheat := private_.calc_heat(greatest(0, vme.score), vme.explore_count, 0, 0, 0);
  insert into disc_projects (owner_token, owner_user_id, name, link, category, intro,
      has_ad, daily_cap, daily_kcap, heat)
    values (vme.token, vuid, p_name, p_link, p_category, vintro,
      coalesce(p_has_ad, false), coalesce(p_daily_cap, 3), coalesce(p_daily_kcap, 30), vheat)
    returning id into vnewid;
  -- 邀请奖励：好友首次收录，邀请人 +40 分（10 K币）
  vinviter := btrim(coalesce(p_inviter, ''));
  if vinviter <> '' and vinviter <> vact and coalesce(vme.referred_by, '') = '' then
    update disc_users d set score = d.score + 40, updated_at = now()
      where coalesce(d.user_id::text, d.token) = vinviter
        and coalesce(d.referred_by, '') = '';
    if found then
      insert into disc_points_log (token, user_id, type, delta, balance_after, ref_project_name, date)
        select d.token, d.user_id, 'invite', 40, d.score, p_name, private_.bj_date()
        from disc_users d where coalesce(d.user_id::text, d.token) = vinviter;
      update disc_users set referred_by = vinviter, updated_at = now()
        where coalesce(disc_users.user_id::text, disc_users.token) = vact;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'id', vnewid);
end $$;

-- ---------- 编辑 / 上下架 ----------
create or replace function public.rpc_disc_update(
  p_id bigint,
  p_name text default null, p_link text default null, p_category text default null,
  p_intro text default null, p_has_ad boolean default null,
  p_daily_cap int default null, p_daily_kcap int default null, p_status text default null,
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vp record; vme disc_users;
begin
  select * into vp from disc_projects d where d.id = p_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_OFFLINE', 'msg', '项目不存在');
  end if;
  if coalesce(vp.owner_user_id::text, vp.owner_token) <> vact then
    return jsonb_build_object('ok', false, 'code', 'E_NOT_OWNER', 'msg', '只能操作自己的项目');
  end if;
  if p_name is not null then
    p_name := btrim(p_name);
    if char_length(p_name) < 2 or char_length(p_name) > 40 then
      return jsonb_build_object('ok', false, 'code', 'E_NAME', 'msg', '名称需 2~40 字');
    end if;
    update disc_projects set name = p_name where id = vp.id;
  end if;
  if p_link is not null then
    p_link := btrim(p_link);
    if p_link !~* '^https?://\S+$' then
      return jsonb_build_object('ok', false, 'code', 'E_LINK', 'msg', '请粘贴完整的项目链接');
    end if;
    update disc_projects set link = p_link where id = vp.id;
  end if;
  if p_category is not null and p_category in
     ('tool_eff','indie_gem','daily_life','fun_relax','study_prep','tech_exp','design_creative','minimal_open') then
    update disc_projects set category = p_category where id = vp.id;
  end if;
  if p_intro is not null then
    p_intro := btrim(p_intro);
    if char_length(p_intro) < 2 or char_length(p_intro) > 80 then
      return jsonb_build_object('ok', false, 'code', 'E_INTRO', 'msg', '简介需 2~80 字');
    end if;
    update disc_projects set intro = p_intro where id = vp.id;
  end if;
  if p_has_ad is not null then
    update disc_projects set has_ad = p_has_ad where id = vp.id;
  end if;
  if p_daily_cap is not null and p_daily_cap between 1 and 3 then
    update disc_projects set daily_cap = p_daily_cap where id = vp.id;
  end if;
  if p_daily_kcap is not null and p_daily_kcap in (10,30,60) then
    update disc_projects set daily_kcap = p_daily_kcap where id = vp.id;
  end if;
  if p_status is not null and p_status in ('live','paused') then
    if p_status = 'live' then
      select * into vme from private_.ensure_user(p_token, vuid);
      if greatest(0, vme.score) <= 0 and vp.auto_offline then
        return jsonb_build_object('ok', false, 'code', 'E_NO_SCORE', 'msg', '余额不足，先体验赚点 K币再恢复');
      end if;
      update disc_projects set status = 'live', auto_offline = false where id = vp.id;
    else
      update disc_projects set status = 'paused', auto_offline = false where id = vp.id;
    end if;
  end if;
  update disc_projects set updated_at = now() where id = vp.id;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- 删除（物理删除） ----------
create or replace function public.rpc_disc_delete(
  p_id bigint, p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vp record;
begin
  select * into vp from disc_projects d where d.id = p_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_OFFLINE', 'msg', '项目不存在');
  end if;
  if coalesce(vp.owner_user_id::text, vp.owner_token) <> vact then
    return jsonb_build_object('ok', false, 'code', 'E_NOT_OWNER', 'msg', '只能操作自己的项目');
  end if;
  delete from disc_likes where project_id = vp.id;
  delete from disc_projects where id = vp.id;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- 每日签到（普通 +2 分，连续第 7 天 +4 分；口径同小程序） ----------
create or replace function public.rpc_disc_checkin(
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vme disc_users; vtoday text := private_.bj_date();
        vdates text[]; vstreak int := 0; vd date; vdelta int; vnewbal int;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  perform private_.lazy_daily_reset();
  select * into vme from private_.ensure_user(p_token, vuid);
  if vme.checkin_dates @> array[vtoday] then
    return jsonb_build_object('ok', false, 'code', 'E_SIGNED', 'msg', '今天已签到');
  end if;
  vdates := vme.checkin_dates || vtoday;
  vd := vtoday::date;
  loop
    if vd::text = any (vme.checkin_dates) then
      vstreak := vstreak + 1;
      vd := vd - 1;
    else
      exit;
    end if;
  end loop;
  vstreak := vstreak + 1;  -- 今天这份
  vdelta := case when vstreak >= 7 and (vstreak - 1) % 7 = 0 then 4 else 2 end;
  update disc_users set score = score + vdelta, checkin_dates = vdates, updated_at = now()
    where coalesce(disc_users.user_id::text, disc_users.token) = vact
  returning score into vnewbal;
  insert into disc_points_log (token, user_id, type, delta, balance_after, ref_project_name, date)
    values (vme.token, vuid, 'checkin', vdelta, vnewbal, '', vtoday);
  return jsonb_build_object('ok', true, 'delta', vdelta, 'streak', vstreak,
    'balanceK', round(vnewbal::numeric / 4, 1));
end $$;

-- ---------- 开始体验：预建凭证（服务端计时） ----------
create or replace function public.rpc_disc_start(
  p_project_id bigint, p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vp record; vused int; vusedk int; vcnt int;
        vproj record; vpid uuid;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  perform private_.lazy_daily_reset();
  select * into vp from disc_projects d where d.id = p_project_id;
  if not found or vp.status <> 'live' then
    return jsonb_build_object('ok', false, 'code', 'E_OFFLINE', 'msg', '该项目已暂停');
  end if;
  if coalesce(vp.owner_user_id::text, vp.owner_token) = vact then
    return jsonb_build_object('ok', false, 'code', 'E_SELF', 'msg', '这是你自己的项目');
  end if;
  select count(*) into vused from disc_visits v
    where v.project_id = vp.id and v.date = private_.bj_date()
      and coalesce(v.visitor_user_id::text, v.visitor_token) = vact;
  if vused >= vp.daily_cap then
    return jsonb_build_object('ok', false, 'code', 'E_TODAY',
      'msg', '今天已体验 ' || vp.daily_cap || ' 次，明天再来');
  end if;
  vusedk := case when vp.today_key = private_.bj_date() then vp.today_kused else 0 end;
  if vusedk >= vp.daily_kcap * 4 then
    return jsonb_build_object('ok', false, 'code', 'E_FULL', 'msg', '今日曝光预算已用完，明天再来');
  end if;
  select count(*) into vcnt from disc_visits v
    where v.date = private_.bj_date() and coalesce(v.visitor_user_id::text, v.visitor_token) = vact;
  if vcnt >= 50 then
    return jsonb_build_object('ok', false, 'code', 'E_DAY_CAP', 'msg', '今日体验次数已达上限，明天再来');
  end if;
  select * into vproj from disc_projects d
    where d.status = 'live' and coalesce(d.owner_user_id::text, d.owner_token) = vact
    order by d.created_at asc limit 1;
  insert into disc_pendings (visitor_token, visitor_user_id, project_id, visit_seq,
      visitor_project_id, visitor_project_name)
    values (coalesce(btrim(coalesce(p_token, '')), 'anon'), vuid, vp.id, vused + 1,
      vproj.id, vproj.name)
    returning disc_pendings.id::text into vpid;
  return jsonb_build_object('ok', true, 'pendingId', vpid);
end $$;

-- ---------- 结算（服务端计时 + 档位 + 回访 + 判重 + 双方记账） ----------
create or replace function public.rpc_disc_settle(
  p_pending_id text, p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vtoday text := private_.bj_date();
        vp record; vpd record; vage int; vstay int; vbase int;
        vis_return boolean; vbonus int; vscore int; vhost_delta int;
        vvisit_id text; vseq int; vlevel text;
        vhostact text;
        vvisitor disc_users; vhost disc_users;
        vpenalty int := 0; vflags int;
        vvc int; vss bigint; vavg int; vheat int;
        vback int := 0;
        vhost_bal int := 0;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  perform private_.lazy_daily_reset();
  select * into vpd from disc_pendings d
    where d.id::text = p_pending_id and d.status = 'open'
      and coalesce(d.visitor_user_id::text, d.visitor_token) = vact;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'E_PENDING', 'msg', '体验凭证已失效');
  end if;
  vage := extract(epoch from (now() - vpd.created_at))::int;
  if vage > 1800 then
    update disc_pendings set status = 'expired' where id = vpd.id;
    return jsonb_build_object('ok', false, 'code', 'E_EXPIRED', 'msg', '停留超时，本次不计分');
  end if;
  select * into vp from disc_projects d where d.id = vpd.project_id;
  if not found or vp.status <> 'live' then
    return jsonb_build_object('ok', false, 'code', 'E_OFFLINE', 'msg', '该项目已暂停');
  end if;
  vhostact := coalesce(vp.owner_user_id::text, vp.owner_token);
  if vhostact = vact then
    return jsonb_build_object('ok', false, 'code', 'E_SELF', 'msg', '不能体验自己的项目');
  end if;
  vstay := vage;
  if vp.has_ad then
    vbase := case when vstay >= 8 then 20 else 0 end;
  else
    vbase := case when vstay < 10 then 0 when vstay < 30 then 4 when vstay < 60 then 6 else 8 end;
  end if;
  -- 回访：近 3 日内我是否体验过对方
  select count(*) into vback from disc_visits v
    where coalesce(v.host_user_id::text, v.host_token) = vhostact
      and coalesce(v.visitor_user_id::text, v.visitor_token) = vact
      and v.date between private_.bj_date(now() - interval '2 days') and vtoday;
  vis_return := vback > 0 and vbase > 0;
  vbonus := case when vis_return then 4 else 0 end;
  vscore := vbase + vbonus;
  vhost_delta := case when vp.has_ad or vpd.visitor_project_id is not null
                      then (case when vp.has_ad then 20 else 4 end) else 0 end;
  vseq := coalesce(vpd.visit_seq, 1);
  vvisit_id := vact || '_' || vhostact || '_' || vtoday || '_' || vseq;

  select * into vvisitor from private_.ensure_user(p_token, vuid);
  -- 扣罚：停留不足且非新用户（第 3 次起扣，单次 ≤4 分、日封顶 24）
  if vbase = 0 then
    vflags := case when vvisitor.inv_key = vtoday then vvisitor.invalid_flags else 0 end + 1;
    if vflags >= 3 then
      vpenalty := least(4, 24 - (case when vvisitor.inv_key = vtoday then vvisitor.penalty_used else 0 end));
      if vpenalty < 0 then vpenalty := 0; end if;
    end if;
    if vpenalty > 0 or vflags > 0 then
      update disc_users set
        invalid_flags = vflags,
        penalty_used = (case when inv_key = vtoday then penalty_used else 0 end) + vpenalty,
        inv_key = vtoday,
        score = score - vpenalty,
        today_key = vtoday,
        today_deducted = today_deducted + vpenalty, updated_at = now()
        where coalesce(disc_users.user_id::text, disc_users.token) = vact;
      if vpenalty > 0 then
        insert into disc_points_log (token, user_id, type, delta, balance_after, ref_project_name, ref_visit_id, date)
          values (vvisitor.token, vuid, 'penalty', -vpenalty,
                  greatest(0, vvisitor.score - vpenalty), '刷时长检测', vvisit_id, vtoday);
      end if;
    end if;
  end if;

  -- 判重（幂等）：同访客+同发布者+同日+同序号只结算一次
  begin
    insert into disc_visits (id, visit_seq, visitor_token, visitor_user_id,
        host_token, host_user_id, project_id, project_name,
        visitor_project_id, visitor_project_name, has_ad, host_delta,
        stay_seconds, base_score, bonus, score, is_return_visit, date)
      values (vvisit_id, vseq, vvisitor.token, vuid, vp.owner_token, vp.owner_user_id,
        vp.id, vp.name, vpd.visitor_project_id, vpd.visitor_project_name,
        vp.has_ad, vhost_delta, vstay, vbase, vbonus, vscore, vis_return, vtoday);
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'E_SETTLED', 'msg', '本次体验已结算过');
  end;

  if vscore > 0 then
    update disc_users set score = score + vscore, explore_count = explore_count + 1,
        today_key = vtoday, today_earned = today_earned + vscore, updated_at = now()
      where coalesce(disc_users.user_id::text, disc_users.token) = vact;
    insert into disc_points_log (token, user_id, type, delta, balance_after, ref_project_name, ref_visit_id, date)
      select d.token, d.user_id, 'explore', vbase, d.score, vp.name, vvisit_id, vtoday
      from disc_users d where coalesce(d.user_id::text, d.token) = vact;
    if vbonus > 0 then
      insert into disc_points_log (token, user_id, type, delta, balance_after, ref_project_name, ref_visit_id, date)
        select d.token, d.user_id, 'return_bonus', vbonus, d.score, vp.name, vvisit_id, vtoday
        from disc_users d where coalesce(d.user_id::text, d.token) = vact;
    end if;
  end if;

  -- 发布者：扣费（有曝光价值时）或仅累计被访数
  if vhost_delta > 0 then
    insert into disc_users (token, user_id, name) values (vp.owner_token, vp.owner_user_id, '网友')
      on conflict (token) do update set user_id = coalesce(excluded.user_id, disc_users.user_id);
    update disc_users set score = score - vhost_delta, visited_count = visited_count + 1,
        today_key = vtoday, today_deducted = today_deducted + vhost_delta, updated_at = now()
      where coalesce(disc_users.user_id::text, disc_users.token) = vhostact
    returning score into vhost_bal;
    insert into disc_points_log (token, user_id, type, delta, balance_after, ref_project_name, ref_visit_id, date)
      select d.token, d.user_id, 'visited', -vhost_delta, d.score, vp.name, vvisit_id, vtoday
      from disc_users d where coalesce(d.user_id::text, d.token) = vhostact;
  else
    insert into disc_users (token, user_id, name) values (vp.owner_token, vp.owner_user_id, '网友')
      on conflict (token) do update set user_id = coalesce(excluded.user_id, disc_users.user_id);
    update disc_users set visited_count = visited_count + 1, today_key = vtoday, updated_at = now()
      where coalesce(disc_users.user_id::text, disc_users.token) = vhostact;
    select d.score into vhost_bal from disc_users d where coalesce(d.user_id::text, d.token) = vhostact;
  end if;

  -- 项目计数 + 热度
  if vscore > 0 then
    select d.visit_count + 1, d.stay_sum + vstay into vvc, vss from disc_projects d where d.id = vp.id;
    vavg := round(vss::numeric / vvc)::int;
    vheat := private_.calc_heat(greatest(0, vhost_bal),
      (select d2.explore_count from disc_users d2 where coalesce(d2.user_id::text, d2.token) = vhostact),
      vvc, vavg, vp.like_count);
    update disc_projects set visit_count = vvc, stay_sum = vss, avg_stay = vavg,
        today_used = case when today_key = vtoday then today_used + 1 else 1 end,
        today_kused = case when today_key = vtoday then today_kused + vhost_delta else vhost_delta end,
        today_key = vtoday, heat = vheat, updated_at = now()
      where id = vp.id;
  else
    update disc_projects set today_key = vtoday where id = vp.id;
  end if;

  update disc_pendings set status = 'settled' where id = vpd.id;

  -- 自动上下架：余额 ≤0 下架名下 live 项目；余额 >0 恢复 auto_offline 项目
  update disc_projects set status = 'paused', auto_offline = true, updated_at = now()
    where coalesce(disc_projects.owner_user_id::text, disc_projects.owner_token) = vact
      and disc_projects.status = 'live'
      and exists (select 1 from disc_users d3
                  where coalesce(d3.user_id::text, d3.token) = vact and d3.score <= 0);
  update disc_projects set status = 'paused', auto_offline = true, updated_at = now()
    where coalesce(disc_projects.owner_user_id::text, disc_projects.owner_token) = vhostact
      and disc_projects.status = 'live'
      and exists (select 1 from disc_users d4
                  where coalesce(d4.user_id::text, d4.token) = vhostact and d4.score <= 0);
  update disc_projects set status = 'live', auto_offline = false, updated_at = now()
    where ((coalesce(disc_projects.owner_user_id::text, disc_projects.owner_token) = vact
            and exists (select 1 from disc_users d5 where coalesce(d5.user_id::text, d5.token) = vact and d5.score > 0))
        or (coalesce(disc_projects.owner_user_id::text, disc_projects.owner_token) = vhostact
            and exists (select 1 from disc_users d6 where coalesce(d6.user_id::text, d6.token) = vhostact and d6.score > 0)))
      and disc_projects.status = 'paused' and disc_projects.auto_offline;

  vlevel := case when vbase = 0 then 'none' when vp.has_ad then 'ad'
                 when vbase = 4 then 'low' when vbase = 6 then 'mid' else 'full' end;
  return jsonb_build_object('ok', true, 'stay', vstay, 'score', vscore, 'bonus', vbonus,
    'isReturn', vis_return, 'level', vlevel,
    'balanceK', round(greatest(0, (select d7.score from disc_users d7
                      where coalesce(d7.user_id::text, d7.token) = vact))::numeric / 4, 1));
end $$;

-- ---------- 点赞 / 取消 ----------
create or replace function public.rpc_disc_like(
  p_project_id bigint, p_on boolean, p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vp record; vlike_id text; vcap int; vdelta int := 0; vliked boolean := p_on;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  select * into vp from disc_projects d where d.id = p_project_id;
  if not found or vp.status <> 'live' then
    return jsonb_build_object('ok', false, 'code', 'E_OFFLINE', 'msg', '该项目已暂停');
  end if;
  if coalesce(vp.owner_user_id::text, vp.owner_token) = vact then
    return jsonb_build_object('ok', false, 'code', 'E_LIKE_SELF', 'msg', '不能给自己的项目点赞');
  end if;
  vlike_id := vact || '_' || vp.id;
  if p_on then
    if exists (select 1 from disc_likes l where l.id = vlike_id) then
      vliked := true; vdelta := 0;
    else
      select count(*) into vcap from disc_likes l
        where coalesce(l.user_id::text, l.token) = vact and l.date = private_.bj_date();
      if vcap >= 50 then
        return jsonb_build_object('ok', false, 'code', 'E_LIKE_CAP', 'msg', '今日点赞已达上限，明天再来');
      end if;
      begin
        insert into disc_likes (id, token, user_id, project_id, host_token, date)
          values (vlike_id, coalesce(btrim(coalesce(p_token, '')), 'anon'), vuid, vp.id,
                  vp.owner_token, private_.bj_date());
        vdelta := 1;
      exception when unique_violation then
        vdelta := 0;
      end;
    end if;
  else
    delete from disc_likes where id = vlike_id;
    vdelta := case when found then -1 else 0 end;
    vliked := false;
  end if;
  if vdelta <> 0 then
    update disc_projects set like_count = greatest(0, like_count + vdelta) where id = vp.id;
  end if;
  select like_count into vcap from disc_projects where id = vp.id;
  return jsonb_build_object('ok', true, 'liked', vliked, 'likeCount', vcap);
end $$;

-- ---------- 我的面板 ----------
create or replace function public.rpc_disc_overview(
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vme disc_users; vtoday text := private_.bj_date();
        vd0 text := private_.bj_date(now() - interval '2 days');
        vin_hosts text[]; vout_hosts text[]; vh text; vm int := 0; vback int := 0;
        vrr int := -1;
        vstreak int := 0; vd date;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  perform private_.lazy_daily_reset();
  select * into vme from private_.ensure_user(p_token, vuid);
  -- 回访率 / 待回访（近 3 日，按对方维度）
  select coalesce(array_agg(distinct coalesce(v.host_user_id::text, v.host_token)), '{}') into vin_hosts
    from disc_visits v
    where coalesce(v.host_user_id::text, v.host_token) = vact
      and v.date between vd0 and vtoday
      and coalesce(v.visitor_user_id::text, v.visitor_token) <> vact;
  select coalesce(array_agg(distinct coalesce(v.visitor_user_id::text, v.visitor_token)), '{}') into vout_hosts
    from disc_visits v
    where coalesce(v.visitor_user_id::text, v.visitor_token) = vact
      and v.date between vd0 and vtoday
      and coalesce(v.host_user_id::text, v.host_token) <> vact;
  foreach vh in array vin_hosts loop
    if vh = any (vout_hosts) then vm := vm + 1; else vback := vback + 1; end if;
  end loop;
  if coalesce(array_length(vin_hosts, 1), 0) > 0 then
    vrr := round(vm::numeric * 100 / array_length(vin_hosts, 1));
  end if;
  -- 连续签到天数（今天没签也不打断连续：从昨天往前数）
  vd := case when vme.checkin_dates @> array[vtoday] then vtoday::date else vtoday::date - 1 end;
  loop
    if vd::text = any (vme.checkin_dates) then
      vstreak := vstreak + 1;
      vd := vd - 1;
    else
      exit;
    end if;
  end loop;
  return jsonb_build_object('ok', true,
    'user', jsonb_build_object(
      'score', greatest(0, vme.score), 'scoreK', round(vme.score::numeric / 4, 1),
      'todayEarnedK', round((case when vme.today_key = vtoday then vme.today_earned else 0 end)::numeric / 4, 1),
      'todayDeductedK', round((case when vme.today_key = vtoday then vme.today_deducted else 0 end)::numeric / 4, 1),
      'exploreCount', vme.explore_count, 'visitedCount', vme.visited_count,
      'checkinToday', vme.checkin_dates @> array[vtoday],
      'streak', vstreak
    ),
    'returnRate', vrr, 'backCount', vback,
    'myProjects', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'link', p.link, 'category', p.category, 'intro', p.intro,
        'hasAd', p.has_ad, 'dailyCap', p.daily_cap, 'dailyKCap', p.daily_kcap,
        'status', p.status, 'autoOffline', p.auto_offline,
        'visitCount', p.visit_count, 'avgStay', p.avg_stay, 'likeCount', p.like_count,
        'heat', p.heat, 'returnRate', p.return_rate,
        'todayUsed', case when p.today_key = vtoday then p.today_used else 0 end,
        'kUsed', round((case when p.today_key = vtoday then p.today_kused else 0 end)::numeric / 4)
      ) order by p.created_at desc)
      from disc_projects p
      where coalesce(p.owner_user_id::text, p.owner_token) = vact
    ), '[]'::jsonb));
end $$;

-- ---------- 体验记录（dir: out|in） ----------
create or replace function public.rpc_disc_records(
  p_dir text default 'out', p_limit int default 30, p_offset int default 0,
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vrows jsonb; vtotal int; vlim int := least(greatest(coalesce(p_limit, 30), 1), 100);
        voff int := greatest(coalesce(p_offset, 0), 0);
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  select count(*) into vtotal from disc_visits v
    where (case when p_dir = 'in' then coalesce(v.host_user_id::text, v.host_token)
                else coalesce(v.visitor_user_id::text, v.visitor_token) end) = vact;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', v.id, 'projectName', v.project_name, 'staySeconds', v.stay_seconds,
      'score', v.score, 'baseScore', v.base_score, 'bonus', v.bonus,
      'isReturnVisit', v.is_return_visit, 'hasAd', v.has_ad, 'hostDelta', v.host_delta,
      'visitorProjectId', v.visitor_project_id, 'visitorProjectName', v.visitor_project_name,
      'createdAt', extract(epoch from v.created_at)::bigint * 1000
    ) order by v.created_at desc), '[]'::jsonb)
  into vrows
  from disc_visits v
  where (case when p_dir = 'in' then coalesce(v.host_user_id::text, v.host_token)
              else coalesce(v.visitor_user_id::text, v.visitor_token) end) = vact
  limit vlim offset voff;
  return jsonb_build_object('ok', true, 'list', vrows, 'total', vtotal,
    'hasMore', voff + vlim < vtotal);
end $$;

-- ---------- K币流水 ----------
create or replace function public.rpc_disc_points_log(
  p_limit int default 30, p_offset int default 0,
  p_token text default '', p_user_id bigint default null)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vuid bigint := nullif(p_user_id, 0);
        vact text := private_.actor_of(p_token, vuid);
        vrows jsonb; vtotal int; vlim int := least(greatest(coalesce(p_limit, 30), 1), 100);
        voff int := greatest(coalesce(p_offset, 0), 0);
        vmonth text := substring(private_.bj_date(), 1, 7);
        vplus bigint := 0; vminus bigint := 0;
begin
  if vact is null then
    return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '缺少身份标识');
  end if;
  select count(*) into vtotal from disc_points_log l
    where coalesce(l.user_id::text, l.token) = vact;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'type', l.type, 'delta', l.delta, 'balanceAfter', l.balance_after,
      'ref', l.ref_project_name, 'createdAt', extract(epoch from l.created_at)::bigint * 1000
    ) order by l.created_at desc), '[]'::jsonb)
  into vrows
  from disc_points_log l
  where coalesce(l.user_id::text, l.token) = vact
  limit vlim offset voff;
  select coalesce(sum(greatest(l.delta, 0)), 0), coalesce(sum(least(l.delta, 0)), 0)
    into vplus, vminus
  from disc_points_log l
  where coalesce(l.user_id::text, l.token) = vact and l.date >= vmonth || '-01';
  return jsonb_build_object('ok', true, 'list', vrows, 'total', vtotal,
    'monthPlusK', round(vplus::numeric / 4, 1), 'monthMinusK', round((-vminus)::numeric / 4, 1),
    'hasMore', voff + vlim < vtotal);
end $$;

-- ---------- 排行榜（contrib 贡献榜 / hot 热门榜） ----------
create or replace function public.rpc_disc_rank(
  p_type text default 'contrib', p_n int default 50)
returns jsonb language plpgsql security definer set search_path = public, private_ as $$
declare vrows jsonb; vn int := least(greatest(coalesce(p_n, 50), 1), 50);
begin
  perform private_.lazy_daily_reset();
  if p_type = 'hot' then
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'category', p.category,
        'visitCount', p.visit_count, 'heat', p.heat
      ) order by p.visit_count desc, p.heat desc), '[]'::jsonb)
    into vrows
    from (select * from disc_projects where status = 'live' limit vn) p;
    return jsonb_build_object('ok', true, 'type', 'hot', 'list', vrows);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', d.name, 'exploreCount', d.explore_count, 'scoreK', round(d.score::numeric / 4, 1)
    ) order by d.explore_count desc), '[]'::jsonb)
  into vrows
  from (select * from disc_users where explore_count > 0 limit vn) d;
  return jsonb_build_object('ok', true, 'type', 'contrib', 'list', vrows);
end $$;
