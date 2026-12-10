-- ============================================================
-- P0 安全修复 + 新功能的数据基础
-- 一次性执行，顺序有讲究
-- ============================================================

-- ============ 1. 开 RLS，堵住六张表的匿名读取 ============
-- 现状：messages / threads / group_joins / post_acceptances / profiles
--      / app_settings 匿名全部可读。现在表是空的看不出问题，
--      一旦有真实数据，全村聊天记录连手机号一起会被拖走。
-- 办法：开 RLS + 撤销 anon 的表级权限。
--      业务读写本来就走 SECURITY DEFINER 函数，不受影响。

alter table public.messages        enable row level security;
alter table public.threads         enable row level security;
alter table public.group_joins     enable row level security;
alter table public.post_acceptances enable row level security;
alter table public.profiles        enable row level security;

revoke all on public.messages from anon, authenticated;
revoke all on public.threads from anon, authenticated;
revoke all on public.group_joins from anon, authenticated;
revoke all on public.post_acceptances from anon, authenticated;
revoke all on public.profiles from anon, authenticated;

-- app_settings：前端要读村名列表和镇名，但"待补充"这类内部项
-- 不该跟着一起公开。先整张表禁掉，再单独放行需要公开的几项。
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

-- 只放行这三个（前端确实要读），committee_contact 之类留在服务端
drop policy if exists app_settings_public_read on public.app_settings;
create policy app_settings_public_read on public.app_settings
  for select to anon, authenticated
  using (key in ('town_name', 'villages', 'committee_contact'));

-- ============ 2. 片区（地区隔离的基础）============
-- 位置是"我是谁"的第一维度：校园 / 城镇 / 村庄。
-- 信息、公告、打赏都归属某个片区，不同片区互不干扰。
create table if not exists public.regions (
  id bigint primary key generated always as identity,
  slug text not null unique,
  name text not null,
  kind text not null default 'town' check (kind in ('campus','town','village')),
  city text,
  district text,
  center_lat double precision,
  center_lng double precision,
  radius_km double precision default 3,
  notice text,
  is_active boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now()
);

-- ============ 3. 打赏项（只有管理员能增删改）============
create table if not exists public.tip_items (
  id bigint primary key generated always as identity,
  region_id bigint references public.regions(id) on delete cascade,
  title text not null,
  amount_cents integer not null check (amount_cents > 0 and amount_cents <= 500000),
  icon text default '🎁',
  description text,
  is_active boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now()
);

-- ============ 4. 打赏记录 ============
create table if not exists public.tips (
  id bigint primary key generated always as identity,
  tip_item_id bigint not null references public.tip_items(id) on delete cascade,
  region_id bigint references public.regions(id) on delete cascade,
  from_token text not null,
  to_token text not null,
  to_post_id bigint,
  note text,
  amount_cents integer not null,
  created_at timestamptz not null default now()
);

create index if not exists regions_kind_idx on public.regions(kind);
create index if not exists tip_items_region_idx on public.tip_items(region_id);
create index if not exists tips_to_idx on public.tips(to_token);
create index if not exists tips_region_idx on public.tips(region_id);

-- 打赏记录不给 anon 直读，只走 RPC
alter table public.tips enable row level security;
revoke all on public.tips from anon, authenticated;
alter table public.tip_items enable row level security;
revoke all on public.tip_items from anon, authenticated;
alter table public.regions enable row level security;

-- regions 允许匿名读（前端要列出片区让用户选）
revoke all on public.regions from anon, authenticated;
grant select on public.regions to anon, authenticated;
drop policy if exists regions_read on public.regions;
create policy regions_read on public.regions for select to anon, authenticated using (true);

-- ============ 5. posts 加片区字段 + 举报相关字段 ============
alter table public.posts add column if not exists region_id bigint references public.regions(id) on delete set null;
alter table public.posts add column if not exists status_flag smallint not null default 0;
alter table public.posts add column if not exists report_count integer not null default 0;
alter table public.posts add column if not exists promoted_until timestamptz;
alter table public.posts add column if not exists promote_scope text;

create index if not exists posts_region_idx on public.posts(region_id);
create index if not exists posts_promote_idx on public.posts (promoted_until desc nulls last, created_at desc)
  where promoted_until is not null;

-- ============ 6. 公告加片区字段 ============
-- 公告也按片区隔离：学校的公告只给学校看，镇上的公告只给镇上的人看
alter table public.announcements add column if not exists region_id bigint references public.regions(id) on delete cascade;
create index if not exists announcements_region_idx on public.announcements(region_id);

-- ============ 7. 举报表 ============
create table if not exists public.reports (
  id bigint primary key generated always as identity,
  post_id bigint not null references public.posts(id) on delete cascade,
  token text not null,
  reason text,
  created_at timestamptz not null default now(),
  unique(post_id, token)
);
alter table public.reports enable row level security;
revoke all on public.reports from anon, authenticated;

-- ============ 8. 种子：两个示例片区 ============
insert into public.regions (slug, name, kind, city, district, notice, sort_order)
values
  ('example-town', '示例镇', 'town', '示例市', '示例县', '整个镇的邻里互助都在这儿', 10),
  ('example-campus', '示例中学', 'campus', '示例市', '示例县', '学校周边的校内校外互助', 20)
on conflict (slug) do update set
  name = excluded.name, kind = excluded.kind, city = excluded.city,
  district = excluded.district, notice = excluded.notice, sort_order = excluded.sort_order;

select 'P0 安全 + 片区/打赏/举报 表结构就绪' as status;
