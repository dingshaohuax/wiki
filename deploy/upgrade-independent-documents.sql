-- 现有多用户站点升级。停止 Wiki 并备份后，由表所有者执行。已启用 Artalk 权限策略的站点还需更新评论视图。
BEGIN;
SET LOCAL search_path TO "wiki";
CREATE UNIQUE INDEX IF NOT EXISTS books_owner_id_idx ON books(user_id, id);
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'documents'::regclass AND attname = 'user_id' AND NOT attisdropped) THEN
        ALTER TABLE books ALTER COLUMN category_id DROP NOT NULL;
        DROP INDEX IF EXISTS books_owner_idx;
        ALTER TABLE documents ADD COLUMN user_id bigint, ADD COLUMN category_id bigint;
        UPDATE documents d SET user_id = b.user_id FROM books b WHERE b.id = d.book_id;
        ALTER TABLE documents
            ALTER COLUMN user_id SET NOT NULL,
            ADD FOREIGN KEY (user_id) REFERENCES users(id),
            ALTER COLUMN book_id DROP NOT NULL,
            DROP CONSTRAINT IF EXISTS documents_book_id_fkey,
            ADD CONSTRAINT documents_owner_book_fk FOREIGN KEY (user_id, book_id) REFERENCES books(user_id, id) ON DELETE CASCADE,
            ADD CONSTRAINT documents_owner_category_fk FOREIGN KEY (user_id, category_id) REFERENCES categories(user_id, id) ON DELETE RESTRICT,
            ADD CONSTRAINT documents_placement_check CHECK (book_id IS NULL OR category_id IS NULL),
            ADD CONSTRAINT documents_tree_check CHECK (book_id IS NOT NULL OR (parent_id IS NULL AND section_id IS NULL));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS documents_owner_category_idx ON documents(user_id, category_id, id) WHERE book_id IS NULL;
COMMIT;
