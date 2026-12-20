-- Artalk 建表后、启用个人留言板或切换站点时，由管理员用 psql 执行。
\set ON_ERROR_STOP on
\set artalk_site ''
\getenv artalk_site ARTALK_SITE
-- 未提供站点名时停止，避免替换已有策略。
SELECT btrim(:'artalk_site', E' \t\r\n') AS site_name WHERE :'artalk_site' ~ '[^[:space:]]' \gset

BEGIN;
CREATE OR REPLACE VIEW wiki.comment_pages WITH (security_barrier = true) AS
WITH RECURSIVE visible(id) AS (
    SELECT d.id FROM wiki.documents d LEFT JOIN wiki.books b ON b.id = d.book_id
    WHERE (d.book_id IS NULL OR (b.visible AND b.view_pwd = ''))
      AND d.visible AND d.view_pwd = '' AND d.parent_id IS NULL
    UNION
    SELECT d.id FROM wiki.documents d JOIN visible v ON d.parent_id = v.id
    WHERE d.visible AND d.view_pwd = ''
)
SELECT '/doc/' || id AS page_key FROM visible
UNION ALL SELECT '/guestbook'
UNION ALL SELECT '/guestbook/' || coalesce(nullif(legacy_guestbook, ''), id::text) FROM wiki.users;
GRANT USAGE ON SCHEMA wiki TO wiki_artalk;
GRANT SELECT ON wiki.comment_pages TO wiki_artalk;

-- Artalk 自己拥有这两张表，故需 FORCE。文档重新公开时原有评论可恢复。
ALTER TABLE artalk.atk_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE artalk.atk_pages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wiki_visible ON artalk.atk_pages;
CREATE POLICY wiki_visible ON artalk.atk_pages TO wiki_artalk
    USING (site_name = :'site_name' AND key IN (SELECT page_key FROM wiki.comment_pages));

ALTER TABLE artalk.atk_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE artalk.atk_comments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wiki_visible ON artalk.atk_comments;
CREATE POLICY wiki_visible ON artalk.atk_comments TO wiki_artalk
    USING (site_name = :'site_name' AND page_key IN (SELECT page_key FROM wiki.comment_pages));
COMMIT;
