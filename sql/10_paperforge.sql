-- ============================================================
-- 论文查重（PaperForge Web Engine）· 账号内的自建库与检测记录
--
-- 设计要点：
--   · 检测本身在浏览器里跑（paperforge/web-engine），原文不出本机；
--     服务端只存「自建库」的规范化文本 与「检测记录」的摘要 + 命中片段。
--   · 全部走 security definer RPC（与站内其它板块一致），表不对 anon 直接开放。
--   · 上限：自建库 30 篇/账号（每篇规范化文本 ≤ 40 万字），检测记录 200 条/账号。
-- ============================================================

create table if not exists public.pf_doc (
  id            bigserial primary key,
  user_id       text not null,
  title         text not null,
  filename      text,
  source_format text,
  char_count    integer not null default 0,
  word_count    integer not null default 0,
  norm_text     text not null,
  content_hash  text not null,
  created_at    timestamptz not null default now()
);

create index if not exists pf_doc_user_idx on public.pf_doc (user_id, created_at desc);
create unique index if not exists pf_doc_user_hash_uidx on public.pf_doc (user_id, content_hash);

create table if not exists public.pf_report (
  id          bigserial primary key,
  user_id     text not null,
  kind        text not null default 'check',
  title       text not null,
  doc_chars   integer not null default 0,
  word_count  integer not null default 0,
  similarity  numeric(5,1) not null default 0,
  aigc_score  numeric(5,1),
  summary     jsonb not null default '{}'::jsonb,
  payload     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists pf_report_user_idx on public.pf_report (user_id, created_at desc);

revoke all on public.pf_doc from anon, authenticated;
revoke all on public.pf_report from anon, authenticated;

-- ------------------------------------------------------------
-- 身份解析：站内 sk_proxy_ Key 可直接反查账号（sha256），否则沿用
-- private_.actor_of(p_token, p_user_id) 的既有口径（账号 id 或设备 token）。
-- 反查不到时回落到 actor_of，不阻塞正常登录用户。
-- ------------------------------------------------------------
create or replace function private_.pf_actor(p_token text, p_user_id text) returns text
language plpgsql stable security definer set search_path = public, private_ as $$
declare
  v text := null;
begin
  if coalesce(p_token, '') like 'sk_proxy_%' then
    select k.user_id::text into v
      from public.llm_api_keys k
     where k.key_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
       and k.is_active
     limit 1;
    if v is not null then return v; end if;
  end if;
  return private_.actor_of(p_token, p_user_id);
end $$;

-- ------------------------------------------------------------
-- 自建库：列表
-- ------------------------------------------------------------
create or replace function public.rpc_pf_library_list(
  p_token text default '',
  p_user_id text default null,
  p_full boolean default false
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.pf_actor(p_token, p_user_id);
  vdocs jsonb;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号'); end if;

  select coalesce(jsonb_agg(x order by x->>'createdAt' desc), '[]'::jsonb) into vdocs from (
    select jsonb_build_object(
      'id', d.id,
      'title', d.title,
      'filename', d.filename,
      'sourceFormat', d.source_format,
      'charCount', d.char_count,
      'wordCount', d.word_count,
      'createdAt', d.created_at,
      'normLength', length(d.norm_text)
    ) || case when p_full then jsonb_build_object('normText', d.norm_text) else '{}'::jsonb end as x
      from public.pf_doc d
     where d.user_id = vuid
     order by d.created_at desc
     limit 60
  ) t;

  return jsonb_build_object('ok', true, 'docs', vdocs,
    'limit', 30, 'totalChars', (select coalesce(sum(length(norm_text)), 0) from public.pf_doc where user_id = vuid));
end $$;

-- ------------------------------------------------------------
-- 自建库：新增（规范化文本入库，按内容哈希去重）
-- ------------------------------------------------------------
create or replace function public.rpc_pf_library_add(
  p_token text default '',
  p_user_id text default null,
  p_title text default '',
  p_norm_text text default '',
  p_char_count integer default 0,
  p_word_count integer default 0,
  p_filename text default null,
  p_source_format text default 'docx'
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.pf_actor(p_token, p_user_id);
  vtitle text := btrim(coalesce(p_title, ''));
  vnorm text := coalesce(p_norm_text, '');
  vhash text;
  vcount integer;
  vtotal bigint;
  vid bigint;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号'); end if;
  if length(vtitle) = 0 then vtitle := '未命名文档'; end if;
  vtitle := left(vtitle, 120);
  if length(vnorm) < 60 then
    return jsonb_build_object('ok', false, 'code', 'E_SHORT', 'msg', '文档内容太短（至少 60 个有效字符），无法作为比对来源');
  end if;
  if length(vnorm) > 400000 then
    return jsonb_build_object('ok', false, 'code', 'E_LONG', 'msg', '单篇文档过长（上限约 40 万有效字符），请分篇入库');
  end if;

  select count(*), coalesce(sum(length(norm_text)), 0) into vcount, vtotal
    from public.pf_doc where user_id = vuid;
  if vcount >= 30 then
    return jsonb_build_object('ok', false, 'code', 'E_LIMIT', 'msg', '自建库最多 30 篇，先删掉不需要的再添加');
  end if;
  if vtotal + length(vnorm) > 3000000 then
    return jsonb_build_object('ok', false, 'code', 'E_LIMIT', 'msg', '自建库总容量已满（约 300 万有效字符），先删掉旧文档');
  end if;

  vhash := encode(extensions.digest(vnorm, 'sha256'), 'hex');
  begin
    insert into public.pf_doc(user_id, title, filename, source_format, char_count, word_count, norm_text, content_hash)
    values (vuid, vtitle, left(coalesce(p_filename, ''), 160), left(coalesce(p_source_format, 'docx'), 16),
            greatest(0, coalesce(p_char_count, 0)), greatest(0, coalesce(p_word_count, 0)), vnorm, vhash)
    returning id into vid;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'E_DUP', 'msg', '这篇文档已经在库里了（内容完全相同）');
  end;

  return jsonb_build_object('ok', true, 'id', vid, 'count', vcount + 1);
end $$;

-- ------------------------------------------------------------
-- 自建库：删除
-- ------------------------------------------------------------
create or replace function public.rpc_pf_library_del(
  p_token text default '',
  p_user_id text default null,
  p_id bigint default 0
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.pf_actor(p_token, p_user_id);
  vn integer;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号'); end if;
  delete from public.pf_doc where id = p_id and user_id = vuid;
  get diagnostics vn = row_count;
  if vn = 0 then return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND', 'msg', '这条记录已经不在了'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------
-- 检测记录：新增（只存摘要 + 片段，不存全文）
-- ------------------------------------------------------------
create or replace function public.rpc_pf_report_add(
  p_token text default '',
  p_user_id text default null,
  p_kind text default 'check',
  p_title text default '',
  p_doc_chars integer default 0,
  p_word_count integer default 0,
  p_similarity numeric default 0,
  p_aigc_score numeric default null,
  p_summary jsonb default '{}'::jsonb,
  p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.pf_actor(p_token, p_user_id);
  vpayload jsonb := coalesce(p_payload, '{}'::jsonb);
  vcount integer;
  vid bigint;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号'); end if;
  if length(vpayload::text) > 400000 then
    vpayload := jsonb_build_object('truncated', true);
  end if;

  select count(*) into vcount from public.pf_report where user_id = vuid;
  if vcount >= 200 then
    delete from public.pf_report where id in (
      select id from public.pf_report where user_id = vuid order by created_at asc limit 50);
  end if;

  insert into public.pf_report(user_id, kind, title, doc_chars, word_count, similarity, aigc_score, summary, payload)
  values (vuid, left(coalesce(p_kind, 'check'), 24), left(coalesce(nullif(btrim(p_title), ''), '未命名检测'), 140),
          greatest(0, coalesce(p_doc_chars, 0)), greatest(0, coalesce(p_word_count, 0)),
          round(greatest(0, least(100, coalesce(p_similarity, 0))), 1),
          case when p_aigc_score is null then null else round(greatest(0, least(100, p_aigc_score)), 1) end,
          coalesce(p_summary, '{}'::jsonb), vpayload)
  returning id into vid;

  return jsonb_build_object('ok', true, 'id', vid);
end $$;

-- ------------------------------------------------------------
-- 检测记录：列表 / 详情 / 删除
-- ------------------------------------------------------------
create or replace function public.rpc_pf_report_list(
  p_token text default '',
  p_user_id text default null,
  p_limit integer default 50
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.pf_actor(p_token, p_user_id);
  vlist jsonb;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号'); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'kind', r.kind, 'title', r.title, 'docChars', r.doc_chars, 'wordCount', r.word_count,
      'similarity', r.similarity, 'aigcScore', r.aigc_score, 'summary', r.summary, 'createdAt', r.created_at
    ) order by r.created_at desc), '[]'::jsonb) into vlist
    from (
      select * from public.pf_report where user_id = vuid order by created_at desc
      limit greatest(1, least(200, coalesce(p_limit, 50)))
    ) r;
  return jsonb_build_object('ok', true, 'reports', vlist,
    'total', (select count(*) from public.pf_report where user_id = vuid));
end $$;

create or replace function public.rpc_pf_report_get(
  p_token text default '',
  p_user_id text default null,
  p_id bigint default 0
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.pf_actor(p_token, p_user_id);
  v record;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号'); end if;
  select * into v from public.pf_report where id = p_id and user_id = vuid;
  if not found then return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND', 'msg', '这条记录已经不在了'); end if;
  return jsonb_build_object('ok', true, 'report', jsonb_build_object(
    'id', v.id, 'kind', v.kind, 'title', v.title, 'docChars', v.doc_chars, 'wordCount', v.word_count,
    'similarity', v.similarity, 'aigcScore', v.aigc_score, 'summary', v.summary,
    'payload', v.payload, 'createdAt', v.created_at));
end $$;

create or replace function public.rpc_pf_report_del(
  p_token text default '',
  p_user_id text default null,
  p_id bigint default 0
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.pf_actor(p_token, p_user_id);
  vn integer;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号'); end if;
  delete from public.pf_report where id = p_id and user_id = vuid;
  get diagnostics vn = row_count;
  if vn = 0 then return jsonb_build_object('ok', false, 'code', 'E_NOT_FOUND', 'msg', '这条记录已经不在了'); end if;
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.rpc_pf_library_list(text, text, boolean) to anon, authenticated;
grant execute on function public.rpc_pf_library_add(text, text, text, text, integer, integer, text, text) to anon, authenticated;
grant execute on function public.rpc_pf_library_del(text, text, bigint) to anon, authenticated;
grant execute on function public.rpc_pf_report_add(text, text, text, text, integer, integer, numeric, numeric, jsonb, jsonb) to anon, authenticated;
grant execute on function public.rpc_pf_report_list(text, text, integer) to anon, authenticated;
grant execute on function public.rpc_pf_report_get(text, text, bigint) to anon, authenticated;
grant execute on function public.rpc_pf_report_del(text, text, bigint) to anon, authenticated;
