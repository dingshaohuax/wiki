CREATE TABLE IF NOT EXISTS wiki_categories (
    id bigserial PRIMARY KEY,
    name varchar(80) NOT NULL CHECK (btrim(name) <> ''),
    description varchar(500) NOT NULL DEFAULT '',
    cover varchar(2048) NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS wiki_books (
    id bigserial PRIMARY KEY,
    category_id bigint NOT NULL REFERENCES wiki_categories(id) ON DELETE RESTRICT,
    title varchar(120) NOT NULL CHECK (btrim(title) <> ''),
    description varchar(500) NOT NULL DEFAULT '',
    cover varchar(2048) NOT NULL DEFAULT '',
    path varchar(80) NOT NULL UNIQUE CHECK (path ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    visible boolean NOT NULL DEFAULT false,
    position integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS wiki_books_category_idx ON wiki_books(category_id);
ALTER TABLE wiki_books ADD COLUMN IF NOT EXISTS view_pwd text NOT NULL DEFAULT '';

-- 旧版内置插图已移到 File Hub，海景图留空即可使用。
UPDATE wiki_categories
SET cover = CASE WHEN cover = '/covers/sea.svg' THEN '' ELSE 'https://file-hub.dingshaohua.com/wiki' || cover END
WHERE cover ~ '^/covers/(sea|vue|react|go|postgres|docker|coffee|alps|kyoto)[.]svg$';
UPDATE wiki_books
SET cover = CASE WHEN cover = '/covers/sea.svg' THEN '' ELSE 'https://file-hub.dingshaohua.com/wiki' || cover END
WHERE cover ~ '^/covers/(sea|vue|react|go|postgres|docker|coffee|alps|kyoto)[.]svg$';

CREATE TABLE IF NOT EXISTS wiki_documents (
    id bigserial PRIMARY KEY,
    book_id bigint NOT NULL REFERENCES wiki_books(id) ON DELETE CASCADE,
    title varchar(180) NOT NULL CHECK (btrim(title) <> ''),
    content text NOT NULL DEFAULT '',
    position integer NOT NULL DEFAULT 0,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS wiki_documents_order_idx ON wiki_documents(book_id, position, id);

ALTER TABLE wiki_documents
    ADD COLUMN IF NOT EXISTS parent_id bigint CHECK (parent_id <> id),
    ADD COLUMN IF NOT EXISTS slug varchar(80),
    ADD COLUMN IF NOT EXISTS visible boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS view_pwd text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS html text,
    ADD COLUMN IF NOT EXISTS created_at timestamptz;

-- 旧版 Wiki 和评论视图只识别 visible。保留试用版设置的口令，让旧服务按隐藏处理。
UPDATE wiki_books SET visible = false WHERE visible AND view_pwd <> '';
UPDATE wiki_documents SET visible = false WHERE visible AND view_pwd <> '';

-- 先加列再设默认值，避免把升级时间写成旧文档的创建时间。
ALTER TABLE wiki_documents ALTER COLUMN created_at SET DEFAULT now();

CREATE INDEX IF NOT EXISTS wiki_documents_recent_idx
    ON wiki_documents (COALESCE(created_at, '-infinity'::timestamptz) DESC, id DESC) WHERE visible;
CREATE UNIQUE INDEX IF NOT EXISTS wiki_documents_slug_idx ON wiki_documents(book_id, slug);
CREATE UNIQUE INDEX IF NOT EXISTS wiki_documents_book_id_idx ON wiki_documents(book_id, id);
CREATE INDEX IF NOT EXISTS wiki_documents_parent_idx ON wiki_documents(book_id, parent_id, position, id);

-- 复合外键确保子文档和父文档必须属于同一本手册。
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'wiki_documents'::regclass AND conname = 'wiki_documents_parent_fk'
    ) THEN
        ALTER TABLE wiki_documents ADD CONSTRAINT wiki_documents_parent_fk
            FOREIGN KEY (book_id, parent_id) REFERENCES wiki_documents(book_id, id) ON DELETE CASCADE;
    END IF;
END;
$$;

-- 只有一份清理计划。next_run 为空表示关闭，启用时绑定当前存储空间。
CREATE TABLE IF NOT EXISTS wiki_asset_cleanup (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    run_time text NOT NULL DEFAULT '03:00' CHECK (run_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    bucket text NOT NULL DEFAULT '',
    next_run timestamptz,
    last_run jsonb
);
INSERT INTO wiki_asset_cleanup DEFAULT VALUES ON CONFLICT DO NOTHING;
