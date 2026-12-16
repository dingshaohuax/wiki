-- 仅在生产环境首次创建受限运行账号时执行。按需单独执行 schema.sql 升级。
\set ON_ERROR_STOP on
\getenv password WIKI_DB_PASSWORD
BEGIN;
CREATE ROLE wiki_web LOGIN PASSWORD :'password';
GRANT USAGE ON SCHEMA public TO wiki_web;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.wiki_books, public.wiki_documents, public.wiki_categories TO wiki_web;
GRANT SELECT, UPDATE ON public.wiki_site_settings, public.wiki_admin_auth TO wiki_web;
GRANT USAGE ON SEQUENCE public.wiki_books_id_seq, public.wiki_documents_id_seq, public.wiki_categories_id_seq TO wiki_web;
COMMIT;
