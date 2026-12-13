-- 在已初始化的 Wiki 库内用 psql 执行一次。密码从环境读取，不进入命令行。
\set ON_ERROR_STOP on
\getenv password ATK_DB_PASSWORD
BEGIN;
CREATE ROLE wiki_artalk LOGIN PASSWORD :'password';
CREATE SCHEMA artalk;
GRANT USAGE, CREATE ON SCHEMA artalk TO wiki_artalk;
ALTER ROLE wiki_artalk IN DATABASE :"DBNAME" SET search_path = artalk;
COMMIT;
