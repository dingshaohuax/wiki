CREATE SCHEMA IF NOT EXISTS "wiki";
SET search_path TO "wiki";

CREATE TABLE IF NOT EXISTS categories (
    id bigserial PRIMARY KEY,
    name varchar(80) NOT NULL CHECK (btrim(name) <> ''),
    description varchar(500) NOT NULL DEFAULT '',
    cover varchar(2048) NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS books (
    id bigserial PRIMARY KEY,
    category_id bigint NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    title varchar(120) NOT NULL CHECK (btrim(title) <> ''),
    description varchar(500) NOT NULL DEFAULT '',
    cover varchar(2048) NOT NULL DEFAULT '',
    path varchar(80) NOT NULL UNIQUE CHECK (path ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    visible boolean NOT NULL DEFAULT true,
    view_pwd text NOT NULL DEFAULT '',
    position integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS books_category_idx ON books(category_id);

CREATE TABLE IF NOT EXISTS book_sections (
    id bigserial PRIMARY KEY,
    book_id bigint NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    title varchar(120) NOT NULL CHECK (btrim(title) <> ''),
    position integer NOT NULL DEFAULT 0,
    UNIQUE (book_id, id)
);

CREATE TABLE IF NOT EXISTS documents (
    id bigserial PRIMARY KEY,
    book_id bigint NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    section_id bigint,
    parent_id bigint CHECK (parent_id <> id),
    slug varchar(80),
    title varchar(180) NOT NULL CHECK (btrim(title) <> ''),
    content text NOT NULL DEFAULT '',
    html text,
    visible boolean NOT NULL DEFAULT true,
    view_pwd text NOT NULL DEFAULT '',
    position integer NOT NULL DEFAULT 0,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (book_id, slug),
    UNIQUE (book_id, id),
    -- 只能关联同一手册的分组。解散分组时保留文档及其所属手册。
    CONSTRAINT documents_section_fk FOREIGN KEY (book_id, section_id) REFERENCES book_sections(book_id, id) ON DELETE SET NULL (section_id),
    -- 子文档和父文档必须属于同一本手册。
    CONSTRAINT documents_parent_fk FOREIGN KEY (book_id, parent_id) REFERENCES documents(book_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS documents_order_idx ON documents(book_id, position, id);
CREATE INDEX IF NOT EXISTS documents_parent_idx ON documents(book_id, parent_id, position, id);
CREATE INDEX IF NOT EXISTS documents_recent_idx
    ON documents (COALESCE(created_at, '-infinity'::timestamptz) DESC, id DESC) WHERE visible;

-- 仅首次建站写入默认值，重新初始化时保留站点配置和管理员凭据。
CREATE TABLE IF NOT EXISTS site_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    name varchar(80) NOT NULL DEFAULT '丁的知识库' CHECK (btrim(name) <> ''),
    brand varchar(24) NOT NULL DEFAULT 'Wiki' CHECK (btrim(brand) <> ''),
    title varchar(80) NOT NULL DEFAULT '丁的知识库' CHECK (btrim(title) <> ''),
    subtitle varchar(200) NOT NULL DEFAULT '记录技术与生活，整理一路上的思考。',
    icon varchar(2048) NOT NULL DEFAULT '',
    banner varchar(2048) NOT NULL DEFAULT '',
    asset_cleanup_enabled boolean NOT NULL DEFAULT true,
    reference_assets boolean NOT NULL DEFAULT false
);
INSERT INTO site_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

-- 单管理员凭据独立保存。未设置密码时只能用邮箱验证码登录。
CREATE TABLE IF NOT EXISTS users (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    email text NOT NULL DEFAULT '',
    username text NOT NULL DEFAULT 'admin' CHECK (btrim(username) <> ''),
    salt text NOT NULL DEFAULT '',
    password_hash text NOT NULL DEFAULT '',
    session_version text NOT NULL DEFAULT '',
    attempts integer NOT NULL DEFAULT 0,
    retry_at timestamptz NOT NULL DEFAULT '-infinity'
);
INSERT INTO users DEFAULT VALUES ON CONFLICT DO NOTHING;
