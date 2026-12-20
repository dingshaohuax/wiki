-- 仅适用于已建好多用户表、当前只有站长的站点。用户名须与 USER_USERNAME 相同。
BEGIN;
UPDATE wiki.users SET username = 'dingshaohua' WHERE id = 1 AND is_admin;
ALTER TABLE wiki.users
    ALTER COLUMN username DROP DEFAULT,
    ALTER COLUMN username TYPE varchar(32),
    ADD CHECK (username ~ '^[a-z][a-z0-9-]{0,30}[a-z0-9]$'),
    ADD COLUMN IF NOT EXISTS nickname varchar(80) NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS legacy_guestbook varchar(32) DEFAULT '',
    ADD COLUMN IF NOT EXISTS bio varchar(500) NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS avatar varchar(2048) NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS banner varchar(2048) NOT NULL DEFAULT '',
    DROP COLUMN IF EXISTS handle;

ALTER TABLE wiki.books
    DROP COLUMN IF EXISTS legacy_path,
    DROP CONSTRAINT IF EXISTS books_path_key;
CREATE UNIQUE INDEX IF NOT EXISTS books_user_id_path_key ON wiki.books(user_id, path);

DELETE FROM wiki.registration_requests WHERE expires_at <= now();
ALTER TABLE wiki.registration_requests ADD COLUMN username varchar(32) NOT NULL UNIQUE;
ALTER TABLE wiki.site_settings
    ADD COLUMN allow_registration boolean NOT NULL DEFAULT false,
    ADD COLUMN require_approval boolean NOT NULL DEFAULT true;
COMMIT;
