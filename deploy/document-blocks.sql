-- 已有存储配额的多用户站点，先备份，再用建表账号在原库中执行，最后发布新版程序。
-- 可重复执行，已有文档和原权限不变。使用自定义运行账号时按 deploy/README.md 补齐授权。
-- 新站直接执行 backend/internal/library/schema.sql 和 deploy/wiki-role.sql 即可。
BEGIN;
SET LOCAL search_path TO wiki;

-- 块正文只存放在此表中。所属文档负责归属和并发版本校验。
CREATE TABLE IF NOT EXISTS document_blocks (
    id uuid PRIMARY KEY,
    document_id bigint NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    content text NOT NULL DEFAULT '',
    permission text NOT NULL DEFAULT 'hidden' CHECK (permission IN ('hidden', 'password', 'users')),
    view_pwd text NOT NULL DEFAULT '',
    CHECK ((permission = 'password') = (view_pwd <> ''))
);
CREATE INDEX IF NOT EXISTS document_blocks_document_idx ON document_blocks(document_id);

CREATE TABLE IF NOT EXISTS document_block_users (
    block_id uuid NOT NULL REFERENCES document_blocks(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (block_id, user_id)
);

-- 使用默认部署的运行账号时，同时授予新表权限。
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'wiki_web') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON wiki.document_blocks, wiki.document_block_users TO wiki_web;
    END IF;
END $$;
COMMIT;
