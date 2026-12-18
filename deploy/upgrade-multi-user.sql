-- 仅供已有的单管理员库升级，先备份。用表所有者执行整个文件一次。
BEGIN;
SET LOCAL search_path = wiki;

-- 旧站只有一条凭据。保留原密码、会话版本和原有内容编号。
INSERT INTO users DEFAULT VALUES ON CONFLICT DO NOTHING;
ALTER TABLE users
    DROP COLUMN singleton,
    ADD COLUMN id bigserial PRIMARY KEY,
    ADD COLUMN is_admin boolean NOT NULL DEFAULT true,
    ADD COLUMN disabled boolean NOT NULL DEFAULT false,
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
    ADD UNIQUE (email),
    ADD UNIQUE (username);
ALTER TABLE users ALTER COLUMN is_admin SET DEFAULT false,
    ADD CHECK (is_admin = (id = 1));

CREATE TABLE registration_requests (
    email text PRIMARY KEY,
    reason text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL
);
ALTER TABLE categories ADD COLUMN user_id bigint NOT NULL DEFAULT 1 REFERENCES users(id),
    ADD UNIQUE (user_id, id);
ALTER TABLE books ADD COLUMN user_id bigint NOT NULL DEFAULT 1 REFERENCES users(id),
    DROP CONSTRAINT books_category_id_fkey,
    ADD FOREIGN KEY (user_id, category_id) REFERENCES categories(user_id, id) ON DELETE RESTRICT;
CREATE INDEX books_owner_idx ON books(user_id);

-- 按仓库的部署模板补授权。使用其他受限运行账号时，将下面的 wiki_web 换成实际角色。
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'wiki_web') THEN
        GRANT SELECT, INSERT, UPDATE ON users TO wiki_web;
        GRANT USAGE ON SEQUENCE users_id_seq TO wiki_web;
        GRANT SELECT, INSERT, UPDATE, DELETE ON registration_requests TO wiki_web;
    END IF;
END $$;
COMMIT;
