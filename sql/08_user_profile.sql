-- ============================================================
-- 用户资料（头像 + 签名）—— 跟注册账号走，不是只存本机
-- ============================================================

create table if not exists public.user_profile (
  user_id    text primary key,              -- 网站账号 user_id（acct.userId）
  avatar     text,                          -- dataURL 图片（缩略 128px）或空
  signature  text,                          -- 一句话签名（<=60）
  updated_at timestamptz not null default now()
);

create or replace function public.rpc_profile_get(
  p_token text default '',
  p_user_id text default null
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.actor_of(p_token, p_user_id);
  v record;
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH'); end if;
  select * into v from public.user_profile where user_id = vuid;
  if not found then return jsonb_build_object('ok', true, 'profile', null); end if;
  return jsonb_build_object('ok', true, 'profile', jsonb_build_object(
    'avatar', v.avatar, 'signature', v.signature, 'updated_at', v.updated_at));
end $$;

create or replace function public.rpc_profile_set(
  p_token text default '',
  p_user_id text default null,
  p_avatar text default null,
  p_signature text default null
) returns jsonb
language plpgsql security definer set search_path = public, private_ as $$
declare
  vuid text := private_.actor_of(p_token, p_user_id);
begin
  if vuid is null then return jsonb_build_object('ok', false, 'code', 'E_AUTH', 'msg', '请先登录'); end if;
  insert into public.user_profile(user_id, avatar, signature, updated_at)
  values (vuid, p_avatar, left(coalesce(p_signature, ''), 60), now())
  on conflict (user_id) do update
    set avatar = coalesce(p_avatar, public.user_profile.avatar),
        signature = coalesce(p_signature, public.user_profile.signature),
        updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.rpc_profile_get(text, text) to anon, authenticated;
grant execute on function public.rpc_profile_set(text, text, text, text) to anon, authenticated;
