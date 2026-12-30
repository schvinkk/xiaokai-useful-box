-- ============================================================
-- 管理密码解锁权益 + 留言板
-- ============================================================

-- 管理员入口：密码正确即给这个账号挂一条 scope='admin' 的权益（30 天），
-- 各板块闸门把 'admin' 当成通行证（免费看羊毛广场、论文查重标准版免费等）。
create or replace function public.rpc_admin_unlock(
  p_password text,
  p_token text default '',
  p_user_id text default ''
) returns jsonb
language plpgsql security definer set search_path = public, private_, extensions as $$
declare
  vuid text := private_.actor_of(p_token, nullif(btrim(coalesce(p_user_id, '')), ''));
  v_hash text;
  v_fail int;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录账号再验证管理员密码'); end if;
  select v into v_hash from public.admin_secret where k = 'delete_pass';
  if v_hash is null then return jsonb_build_object('ok', false, 'code', 'ADMIN_NOT_CONFIGURED', 'msg', '服务端还没配好管理密码'); end if;
  select count(*) into v_fail from public.admin_attempt where ok = false and at > now() - interval '10 minutes';
  if v_fail >= 20 then return jsonb_build_object('ok', false, 'code', 'TOO_MANY_TRIES', 'msg', '尝试次数过多，10 分钟后再试'); end if;
  if p_password is null or p_password = '' or v_hash <> extensions.crypt(p_password, v_hash) then
    insert into public.admin_attempt(ok) values (false);
    return jsonb_build_object('ok', false, 'code', 'BAD_PASSWORD', 'msg', '管理密码不对');
  end if;
  insert into public.admin_attempt(ok) values (true);

  insert into public.user_entitlement (user_key, scope, plan_code, order_no, source, start_at, end_at)
  values (vuid, 'admin', 'admin_unlock', null, 'admin', now(), now() + interval '30 days');
  return jsonb_build_object('ok', true, 'scope', 'admin', 'valid_days', 30, 'msg', '管理员已解锁（30 天）');
end $$;
grant execute on function public.rpc_admin_unlock(text, text, text) to anon, authenticated;

-- 留言板：任何人都能看，登录后能发（正文 ≤500 字，可选联系方式）
create table if not exists public.site_feedback (
  id         bigserial primary key,
  user_key   text,
  nickname   text not null default '',
  body       text not null,
  contact    text not null default '',
  status     text not null default 'open' check (status in ('open', 'done', 'hidden')),
  created_at timestamptz not null default now()
);
create index if not exists site_feedback_idx on public.site_feedback (created_at desc);
revoke all on public.site_feedback from anon, authenticated;

create or replace function public.rpc_feedback_add(
  p_token text default '',
  p_user_id text default '',
  p_body text default '',
  p_contact text default ''
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.actor_of(p_token, nullif(btrim(coalesce(p_user_id, '')), ''));
  vbody text := btrim(coalesce(p_body, ''));
  vnick text;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '登录后再留言，方便我们回复你'); end if;
  if length(vbody) < 5 then return jsonb_build_object('ok', false, 'code', 'E_SHORT', 'msg', '留言太短了（至少 5 个字）'); end if;
  if length(vbody) > 500 then vbody := left(vbody, 500); end if;
  select coalesce(nullif(btrim(username), ''), '匿名用户') into vnick from public.llm_users where id::text = vuid;
  insert into public.site_feedback (user_key, nickname, body, contact)
  values (vuid, coalesce(vnick, '匿名用户'), vbody, left(btrim(coalesce(p_contact, '')), 80));
  return jsonb_build_object('ok', true);
end $$;
grant execute on function public.rpc_feedback_add(text, text, text, text) to anon, authenticated;

create or replace function public.rpc_feedback_list(p_limit integer default 50)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', f.id, 'nickname', f.nickname, 'body', f.body,
      'contact', f.contact, 'status', f.status, 'createdAt', f.created_at)
      order by f.created_at desc)
    from (select * from public.site_feedback where status <> 'hidden' order by created_at desc limit greatest(1, least(200, coalesce(p_limit, 50)))) f), '[]'::jsonb));
$$;
grant execute on function public.rpc_feedback_list(integer) to anon, authenticated;

create or replace function public.rpc_admin_feedback_del(p_password text, p_id bigint)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_hash text;
begin
  select v into v_hash from public.admin_secret where k = 'delete_pass';
  if v_hash is null or v_hash <> extensions.crypt(coalesce(p_password, ''), v_hash) then
    return jsonb_build_object('ok', false, 'code', 'BAD_PASSWORD');
  end if;
  update public.site_feedback set status = 'hidden' where id = p_id;
  return jsonb_build_object('ok', true);
end $$;
grant execute on function public.rpc_admin_feedback_del(text, bigint) to anon, authenticated;
