-- ============================================================
-- 图片上传 + 举报与内容审核
--
-- 两件事：
--   1) 给帖子加图片（二手闲置 / 农产品直卖 / 失物招领 / 农机租赁没图基本成交不了）
--   2) 给公开可写的平台加举报与人工复核（垃圾广告、色情引流、诈骗"高薪招工"）
--
-- 幂等：可以重复执行。
-- ============================================================

-- ============ 1. posts 加 images 列 ============
-- 存 Storage 里的公开路径数组，最多 3 张。
-- 存路径而不是完整 URL：将来域名换了，老数据不用一条条改。
alter table public.posts add column if not exists images text[] default '{}'::text[];

-- anon 没有 posts 的表级 SELECT 权限（只有逐列授权，contact/manage_code 被刻意排除），
-- 所以新增的列必须单独授权，否则前端 select=...images 会直接 42501。
grant select (images) on public.posts to anon;
grant select (images) on public.posts to authenticated;
grant insert (images) on public.posts to anon;
grant insert (images) on public.posts to authenticated;

-- ============ 2. Storage 桶 post-images ============
-- 取舍说明（很重要，README 里也写了一份）：
--   采用「公开桶 + 前端上传后自己拿 URL」的简单做法。
--   桶是 public 的，所以图片任何人拿到链接都能看 —— 这是刻意的：
--   帖子本身就是公开的，二手物品、农产品、失物招领的图没有理由藏着。
--   写权限靠 anon key + 下面的 INSERT 策略限定在这个桶里；
--   文件名用 uuid v4，不可猜，所以「按名字删别人的图」这种攻击没法定向实施。
--
-- 单文件上限 2MB：前端已经压到长边 1280px / 质量 0.8，正常手机照片压完只有 100~300KB。
-- 这个上限是兜底，防止有人绕过前端直接 POST 一个 50MB 的文件把免费额度吃光。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('post-images', 'post-images', true, 2097152,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 只允许往这个桶里放东西；不放开 SELECT/DELETE 的通用策略。
drop policy if exists post_images_insert on storage.objects;
create policy post_images_insert on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'post-images');

-- 编辑时用户可能撤掉一张图，需要把桶里的旧文件删掉（否则白占 1GB 免费额度）。
-- 只能删本桶里的文件；文件名不可猜，实际风险很低。
drop policy if exists post_images_delete on storage.objects;
create policy post_images_delete on storage.objects
  for delete to anon, authenticated
  using (bucket_id = 'post-images');

-- ============ 3. 举报相关 RPC ============
-- 三个函数都是 SECURITY DEFINER：
--   reports 表的 RLS 开着、匿名没有任何表权限，写入只能从函数里走。
--   身份识别沿用发帖那套「每台设备一个 token」，不引入注册登录。

-- 举报一条：同一台设备对同一条只记一次。
-- 举报数达到 3 条自动把 status_flag 置 1（先自动隐藏，再人工复核）。
create or replace function public.rpc_report_post(
  p_post_id bigint,
  p_token   text,
  p_reason  text
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_post    public.posts%rowtype;
  v_cnt     int;
  v_inserted int;
begin
  if p_token is null or char_length(p_token) < 8 then
    return jsonb_build_object('ok', false, 'reason', 'BAD_TOKEN');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'BAD_INPUT');
  end if;

  select * into v_post from public.posts where id = p_post_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
  end if;
  -- 已经下架/待复核的就不用再举报了，避免重复计数
  if coalesce(v_post.status_flag, 0) <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'ALREADY_HIDDEN');
  end if;

  insert into public.reports (post_id, token, reason)
  values (p_post_id, p_token, left(btrim(p_reason), 200))
  on conflict (post_id, token) do nothing;
  get diagnostics v_inserted = row_count;

  if v_inserted = 0 then
    select count(*) into v_cnt from public.reports where post_id = p_post_id;
    return jsonb_build_object('ok', true, 'duplicate', true, 'count', v_cnt);
  end if;

  select count(*) into v_cnt from public.reports where post_id = p_post_id;
  update public.posts
     set report_count = v_cnt,
         status_flag  = case when v_cnt >= 3 then 1 else status_flag end
   where id = p_post_id;

  return jsonb_build_object('ok', true, 'count', v_cnt, 'hidden', (v_cnt >= 3));
end;
$$;

-- 管理后台：看待处理举报。
create or replace function public.rpc_admin_reports(p_password text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $$
declare
  v_hash   text;
  v_fail   int;
  v_reports jsonb;
  v_posts  jsonb;
begin
  select v into v_hash from public.admin_secret where k = 'delete_pass';
  if v_hash is null then return jsonb_build_object('ok', false, 'reason', 'ADMIN_NOT_CONFIGURED'); end if;
  select count(*) into v_fail from public.admin_attempt where ok = false and at > now() - interval '10 minutes';
  if v_fail >= 20 then return jsonb_build_object('ok', false, 'reason', 'TOO_MANY_TRIES'); end if;
  if p_password is null or p_password = '' or v_hash <> extensions.crypt(p_password, v_hash) then
    insert into public.admin_attempt(ok) values (false);
    delete from public.admin_attempt where at < now() - interval '1 day';
    return jsonb_build_object('ok', false, 'reason', 'BAD_PASSWORD');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id,
           'post_id', r.post_id,
           'reason', r.reason,
           'created_at', r.created_at,
           'title', p.title,
           'detail', left(coalesce(p.detail, ''), 120),
           'category', p.category,
           'village', p.village,
           'author_name', p.author_name,
           'post_status', p.status,
           'status_flag', p.status_flag,
           'report_count', p.report_count
         ) order by r.created_at desc, r.id desc), '[]'::jsonb)
    into v_reports
    from public.reports r
    join public.posts p on p.id = r.post_id;

  -- 已经被标记但还没人处理的帖子（status_flag=1/2），方便管理员一眼看全
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id,
           'title', p.title,
           'category', p.category,
           'status_flag', p.status_flag,
           'report_count', p.report_count
         ) order by p.report_count desc, p.id desc), '[]'::jsonb)
    into v_posts
    from public.posts p
   where coalesce(p.status_flag, 0) <> 0;

  return jsonb_build_object('ok', true, 'reports', v_reports, 'flagged', v_posts);
end;
$$;

-- 管理后台：处理一条举报。
--   p_approve = true  → 举报成立，把帖子下架（status_flag = 2）
--   p_approve = false → 举报不成立，撤掉这条举报；
--                       这条帖子如果已经没别的举报了，就把 status_flag 复位、report_count 归零
create or replace function public.rpc_admin_resolve_report(
  p_report_id bigint,
  p_password  text,
  p_approve   boolean
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $$
declare
  v_hash text;
  v_fail int;
  v_r    public.reports%rowtype;
  v_cnt  int;
begin
  select v into v_hash from public.admin_secret where k = 'delete_pass';
  if v_hash is null then return jsonb_build_object('ok', false, 'reason', 'ADMIN_NOT_CONFIGURED'); end if;
  select count(*) into v_fail from public.admin_attempt where ok = false and at > now() - interval '10 minutes';
  if v_fail >= 20 then return jsonb_build_object('ok', false, 'reason', 'TOO_MANY_TRIES'); end if;
  if p_password is null or p_password = '' or v_hash <> extensions.crypt(p_password, v_hash) then
    insert into public.admin_attempt(ok) values (false);
    delete from public.admin_attempt where at < now() - interval '1 day';
    return jsonb_build_object('ok', false, 'reason', 'BAD_PASSWORD');
  end if;

  select * into v_r from public.reports where id = p_report_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
  end if;

  if p_approve then
    -- 举报成立：帖子下架，这一轮举报全部结案
    delete from public.reports where post_id = v_r.post_id;
    update public.posts
       set status_flag = 2
     where id = v_r.post_id;
    return jsonb_build_object('ok', true, 'post_id', v_r.post_id, 'status_flag', 2);
  else
    -- 举报不成立：只撤这一条
    delete from public.reports where id = p_report_id;
    select count(*) into v_cnt from public.reports where post_id = v_r.post_id;
    if v_cnt = 0 then
      update public.posts set status_flag = 0, report_count = 0 where id = v_r.post_id;
    else
      update public.posts set report_count = v_cnt, status_flag = 1 where id = v_r.post_id;
    end if;
    return jsonb_build_object('ok', true, 'post_id', v_r.post_id, 'count', v_cnt);
  end if;
end;
$$;

-- ============ 4. 写图片 ============
-- 单独一个 RPC，不改 rpc_create_post 的签名：
--   改已有函数的参数列表会产生函数重载，老调用方反而对不上（项目里踩过这个坑）。
--   同时它也负责「编辑时删掉的图要清掉」，但只删数据库里的引用，
--   真正的文件删除由前端调 Storage 的 DELETE 接口做（SQL 删 storage.objects 不删 S3 实体）。
create or replace function public.rpc_set_post_images(
  p_post_id bigint,
  p_token   text,
  p_images  text[]
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  r      public.posts%rowtype;
  v_arr  text[] := '{}';
  v_path text;
begin
  if p_token is null or char_length(p_token) < 8 then
    return jsonb_build_object('ok', false, 'reason', 'BAD_TOKEN');
  end if;

  select * into r from public.posts where id = p_post_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'NOT_FOUND');
  end if;
  if r.owner_token is distinct from p_token then
    return jsonb_build_object('ok', false, 'reason', 'NOT_OWNER');
  end if;

  -- 最多 3 张；只认自家桶里的地址，别的一律丢掉
  foreach v_path in array coalesce(p_images, '{}'::text[]) loop
    if v_path is null or v_path = '' then continue; end if;
    if v_path !~ '^/storage/v1/object/public/post-images/[A-Za-z0-9._-]+$' then
      continue;
    end if;
    v_arr := array_append(v_arr, v_path);
    exit when coalesce(array_length(v_arr, 1), 0) >= 3;
  end loop;

  update public.posts set images = v_arr, updated_at = now() where id = p_post_id;
  return jsonb_build_object('ok', true, 'images', to_jsonb(v_arr));
end;
$$;

-- ============ 5. rpc_my_posts 要带上 images ============
-- 「我发布的」和编辑回填都靠它，不然编辑时看不到自己已经传过的图。
-- 整个函数替换（不是新增）：加列必须保持原来的返回结构，前端按 posts[].xxx 取值。
create or replace function public.rpc_my_posts(p_token text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $$
declare arr jsonb;
begin
  if p_token is null or char_length(p_token) < 8 then
    return jsonb_build_object('ok', false, 'reason', 'BAD_TOKEN');
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into arr
  from (
    select id, category, title, detail, village, expected_time, reward, contact,
           status, is_demo, author_name, created_at, updated_at,
           province, city, district, town, identity, manage_code,
           deadline, max_qty, joined, con_dition, pickup_date, unit, qty_desc,
           meta, images,
           case when owner_token = p_token then 'owner' else 'acceptor' end as role
    from public.posts
    where owner_token = p_token or acceptor_token = p_token
  ) x;
  return jsonb_build_object('ok', true, 'posts', arr);
end;
$$;

select '图片上传 + 举报审核 就绪' as status;
