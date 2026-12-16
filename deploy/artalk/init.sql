-- 仅为新站创建独立的 artalk schema，遇到已有 schema 时中止。
\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA artalk;
SELECT NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'wiki_artalk') AS create_role \gset
\if :create_role
    \getenv password ATK_DB_PASSWORD
    CREATE ROLE wiki_artalk LOGIN PASSWORD :'password';
\endif
GRANT USAGE, CREATE ON SCHEMA artalk TO wiki_artalk;
ALTER ROLE wiki_artalk IN DATABASE :"DBNAME" SET search_path = artalk;
COMMIT;
