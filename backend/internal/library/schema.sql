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

-- 仅首次建站写入默认值，重启或升级时保留管理员的配置。
CREATE TABLE IF NOT EXISTS wiki_site_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    name varchar(80) NOT NULL DEFAULT '丁的知识库' CHECK (btrim(name) <> ''),
    brand varchar(24) NOT NULL DEFAULT 'Wiki' CHECK (btrim(brand) <> ''),
    title varchar(80) NOT NULL DEFAULT '丁的知识库' CHECK (btrim(title) <> ''),
    subtitle varchar(200) NOT NULL DEFAULT '记录技术与生活，整理一路上的思考。',
    icon varchar(2048) NOT NULL DEFAULT '',
    banner varchar(2048) NOT NULL DEFAULT ''
);

-- 沿用旧站的图片粘贴偏好。已设置通用资源偏好的站点以新列为准。
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'wiki_site_settings'::regclass AND attname = 'reference_images' AND NOT attisdropped
    ) AND NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'wiki_site_settings'::regclass AND attname = 'reference_assets' AND NOT attisdropped
    ) THEN
        ALTER TABLE wiki_site_settings RENAME COLUMN reference_images TO reference_assets;
    END IF;
END;
$$;
ALTER TABLE wiki_site_settings
    ADD COLUMN IF NOT EXISTS asset_cleanup_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS reference_assets boolean NOT NULL DEFAULT false;
INSERT INTO wiki_site_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

-- 单管理员凭据独立保存。旧站点升级时仍只支持邮箱验证码。
CREATE TABLE IF NOT EXISTS wiki_admin_auth (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    email text NOT NULL DEFAULT '',
    salt text NOT NULL DEFAULT '',
    password_hash text NOT NULL DEFAULT '',
    attempts integer NOT NULL DEFAULT 0,
    retry_at timestamptz NOT NULL DEFAULT '-infinity'
);
INSERT INTO wiki_admin_auth DEFAULT VALUES ON CONFLICT DO NOTHING;
