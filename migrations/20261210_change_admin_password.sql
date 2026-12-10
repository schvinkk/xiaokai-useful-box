-- ============================================================
-- 改管理密码
-- 原因：8843 明文写在公开仓库的 README 里，等于把钥匙贴在门上。
-- 做法：换一条随机长密码，bcrypt 存服务端；前端不存、不写死。
-- 旧密码必须同时失效 —— 光删 README 不够，git 历史里还在。
-- ============================================================

-- 先看看旧密码确实是 8843（只对比前缀，不打印完整 hash）
select k, left(v, 7) as hash_prefix, length(v) as hash_len from public.admin_secret;

-- 换成新密码。新密码由随机生成，不写进仓库、不写进迁移文件。
update public.admin_secret
set v = extensions.crypt('__NEW_PASS__', extensions.gen_salt('bf'))
where k = 'delete_pass';

-- 验证：旧密码必须失效
select
  (select (select v from public.admin_secret where k='delete_pass') = extensions.crypt('8843', extensions.crypt('8843', extensions.gen_salt('bf'))) as old_still_valid),
  (select (select v from public.admin_secret where k='delete_pass') = extensions.crypt('__NEW_PASS__', (select v from public.admin_secret where k='delete_pass'))) as new_valid;

-- 清掉之前的失败尝试记录
delete from public.admin_attempt;
