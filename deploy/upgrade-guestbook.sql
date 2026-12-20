-- 已有用户名的站点在开放改名前执行。旧留言板保留原 Artalk 页面键。
BEGIN;
ALTER TABLE wiki.users ADD COLUMN IF NOT EXISTS legacy_guestbook varchar(32);
ALTER TABLE wiki.users ALTER COLUMN legacy_guestbook SET DEFAULT '';
UPDATE wiki.users SET legacy_guestbook = username WHERE legacy_guestbook IS NULL;
COMMIT;
