-- ============================================================
-- 迁移：微信小程序「体验广场」+「登山计划」→ 网站（Supabase）
-- 建表 + RPC（SECURITY DEFINER）。
-- 身份 = 站台账号 id（llm_users.id）或匿名设备 token（xz_token）。
-- 日期口径统一北京时间。
-- 执行方式：Supabase SQL Editor 或 Management API 分段执行。
-- ============================================================
create schema if not exists private_;

-- ============ 工具函数 ============
create or replace function private_.bj_date(ts timestamptz default now())
returns text language sql immutable as
$$ select to_char((ts at time zone 'Asia/Shanghai'), 'YYYY-MM-DD') $$;

create or replace function private_.week_range()
returns table (wstart text, wend text) language plpgsql stable as $$
declare vd timestamptz; vdow int;
begin
  vd := now() at time zone 'Asia/Shanghai';
  vdow := extract(isodow from vd)::int;
  return query
    select to_char(vd - (vdow-1) * interval '1 day', 'YYYY-MM-DD'),
           to_char(vd - (vdow-1) * interval '1 day' + interval '6 days', 'YYYY-MM-DD');
end $$;

-- 身份标识：账号 id 优先，否则设备 token
create or replace function private_.actor_of(p_token text, p_user_id bigint)
returns text language sql immutable as
$$ select coalesce(nullif(p_user_id, 0)::text, nullif(btrim(coalesce(p_token, '')), '')) $$;

-- 热度公式（与小程序端逐字同构）
create or replace function private_.calc_heat(
  p_score int, p_explore int, p_visit int, p_avgstay int, p_likes int)
returns int language sql immutable as $$
  select greatest(0, coalesce(p_score,0)) + coalesce(p_explore,0) + coalesce(p_visit,0)
       + round(coalesce(p_avgstay,0) * 0.5)::int + coalesce(p_likes,0) * 2
$$;

create or replace function private_.gen_code()
returns text language plpgsql volatile as $$
declare vchars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; vc text := ''; vi int;
begin
  for vi in 1..6 loop
    vc := vc || substr(vchars, floor(random() * 32)::int + 1, 1);
  end loop;
  return vc;
end $$;

-- 懒日重置：跨 0 点后第一次业务调用归零日计数（替代云函数每日定时器）
create or replace function private_.lazy_daily_reset()
returns void language plpgsql as $$
declare vtoday text := private_.bj_date();
begin
  update public.disc_users set
    today_earned = 0, today_deducted = 0, invalid_flags = 0, penalty_used = 0, today_key = vtoday
  where today_key is distinct from vtoday;
  update public.disc_projects set
    today_used = 0, today_kused = 0, today_key = vtoday
  where today_key is distinct from vtoday;
end $$;

-- ============ 登山：路线（公共只读，站长维护） ============
create table if not exists public.hk_routes (
  id text primary key,
  name text not null,
  descr text not null default '',
  category text not null default '入门级',
  tags text[] not null default '{}',
  location text not null default '',
  difficulty text not null default '',
  duration text not null default '',
  altitude text not null default '',
  best_season text not null default '',
  itinerary text[] not null default '{}',
  gear text[] not null default '{}',
  tips text not null default '',
  cover_image text not null default '',
  sort_order int not null default 100,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.hk_routes enable row level security;
drop policy if exists hk_routes_read on public.hk_routes;
create policy hk_routes_read on public.hk_routes
  for select to anon, authenticated using (is_active);

-- ============ 登山：小分队 ============
create table if not exists public.hk_squads (
  id bigint generated always as identity primary key,
  name text not null,
  goal text not null default '',
  code text not null unique,
  owner_token text not null default '',
  owner_user_id bigint,
  created_at timestamptz not null default now()
);

create table if not exists public.hk_squad_members (
  id bigint generated always as identity primary key,
  squad_id bigint not null references public.hk_squads(id) on delete cascade,
  token text not null default '',
  user_id bigint,
  nickname text not null default '组员',
  role text not null default '组员',
  steps int,
  steps_date text not null default '',
  week_steps int not null default 0,
  week_key text not null default '',
  joined_at timestamptz not null default now(),
  unique (squad_id, token)
);
create index if not exists hk_members_squad on public.hk_squad_members(squad_id);

-- ============ 体验广场：项目 ============
create table if not exists public.disc_projects (
  id bigint generated always as identity primary key,
  owner_token text not null default '',
  owner_user_id bigint,
  name text not null,
  link text not null,
  category text not null default 'tool_eff',
  intro text not null default '',
  has_ad boolean not null default false,
  daily_cap int not null default 3,
  daily_kcap int not null default 30,
  status text not null default 'live',
  auto_offline boolean not null default false,
  visit_count int not null default 0,
  stay_sum bigint not null default 0,
  avg_stay int not null default 0,
  like_count int not null default 0,
  heat int not null default 0,
  return_rate int not null default -1,
  today_used int not null default 0,
  today_kused int not null default 0,
  today_key text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists disc_proj_live on public.disc_projects(status, heat desc);
create index if not exists disc_proj_owner on public.disc_projects(owner_token);
create index if not exists disc_proj_uid on public.disc_projects(owner_user_id);

-- ============ 体验广场：用户 ============
create table if not exists public.disc_users (
  token text primary key,
  user_id bigint,
  name text not null default '网友',
  score int not null default 40,
  explore_count int not null default 0,
  visited_count int not null default 0,
  today_earned int not null default 0,
  today_deducted int not null default 0,
  today_key text not null default '',
  invalid_flags int not null default 0,
  penalty_used int not null default 0,
  inv_key text not null default '',
  checkin_dates text[] not null default '{}',
  referred_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists disc_users_uid on public.disc_users(user_id);

-- ============ 体验广场：体验流水 ============
create table if not exists public.disc_visits (
  id text primary key,
  visit_seq int not null default 1,
  visitor_token text not null default '',
  visitor_user_id bigint,
  host_token text not null default '',
  host_user_id bigint,
  project_id bigint not null,
  project_name text not null default '',
  visitor_project_id bigint,
  visitor_project_name text not null default '',
  has_ad boolean not null default false,
  host_delta int not null default 0,
  stay_seconds int not null default 0,
  base_score int not null default 0,
  bonus int not null default 0,
  score int not null default 0,
  is_return_visit boolean not null default false,
  date text not null,
  created_at timestamptz not null default now()
);
create index if not exists disc_visits_vt on public.disc_visits(visitor_token, date);
create index if not exists disc_visits_vu on public.disc_visits(visitor_user_id, date);
create index if not exists disc_visits_ht on public.disc_visits(host_token, date);
create index if not exists disc_visits_hu on public.disc_visits(host_user_id, date);
create index if not exists disc_visits_proj on public.disc_visits(project_id);

-- ============ 体验广场：体验凭证 ============
create table if not exists public.disc_pendings (
  id uuid primary key default gen_random_uuid(),
  visitor_token text not null default '',
  visitor_user_id bigint,
  project_id bigint not null,
  visit_seq int not null default 1,
  visitor_project_id bigint,
  visitor_project_name text not null default '',
  status text not null default 'open',
  created_at timestamptz not null default now()
);

-- ============ 体验广场：K币流水 ============
create table if not exists public.disc_points_log (
  id bigint generated always as identity primary key,
  token text not null default '',
  user_id bigint,
  type text not null,
  delta int not null,
  balance_after int not null default 0,
  ref_project_name text not null default '',
  ref_visit_id text not null default '',
  date text not null,
  created_at timestamptz not null default now()
);

-- ============ 体验广场：点赞 ============
create table if not exists public.disc_likes (
  id text primary key,
  token text not null default '',
  user_id bigint,
  project_id bigint not null,
  host_token text not null default '',
  date text not null,
  created_at timestamptz not null default now()
);

-- 业务表全部开启 RLS，不放行 anon：所有读写走 RPC
do $$
declare vt text;
begin
  foreach vt in array array['hk_squads','hk_squad_members','disc_projects','disc_users',
                            'disc_visits','disc_pendings','disc_points_log','disc_likes']
  loop
    execute format('alter table public.%I enable row level security', vt);
  end loop;
end $$;
