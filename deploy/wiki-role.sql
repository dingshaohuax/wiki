-- 在新版 backend/internal/library/schema.sql 之后用 psql 执行，包含加密块两张表的授权。
-- 首次创建 wiki_web 时从环境变量 WIKI_DB_PASSWORD 读取密码。再次执行保留原密码。
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'wiki_web') AS create_role \gset
\if :create_role
    \getenv password WIKI_DB_PASSWORD
    CREATE ROLE wiki_web LOGIN PASSWORD :'password';
\endif
ALTER ROLE wiki_web IN DATABASE :"DBNAME" SET search_path = wiki;
GRANT USAGE ON SCHEMA wiki TO wiki_web;
GRANT SELECT, INSERT, UPDATE, DELETE ON wiki.books, wiki.book_sections, wiki.documents, wiki.document_blocks, wiki.document_block_users, wiki.categories, wiki.registration_requests TO wiki_web;
GRANT SELECT, UPDATE ON wiki.site_settings TO wiki_web;
GRANT SELECT, INSERT, UPDATE ON wiki.users TO wiki_web;
GRANT USAGE ON SEQUENCE wiki.books_id_seq, wiki.book_sections_id_seq, wiki.documents_id_seq, wiki.categories_id_seq, wiki.users_id_seq TO wiki_web;
COMMIT;
