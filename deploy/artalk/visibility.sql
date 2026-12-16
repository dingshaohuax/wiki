-- 首次启动 Artalk 建表后、开放反向代理前执行。评论服务只需知道公开页面的标识。
\set ON_ERROR_STOP on
BEGIN;
CREATE OR REPLACE VIEW public.wiki_comment_pages WITH (security_barrier = true) AS
WITH RECURSIVE visible(id) AS (
    SELECT d.id FROM public.wiki_documents d JOIN public.wiki_books b ON b.id = d.book_id
    WHERE b.visible AND b.view_pwd = '' AND d.visible AND d.view_pwd = '' AND d.parent_id IS NULL
    UNION
    SELECT d.id FROM public.wiki_documents d JOIN visible v ON d.parent_id = v.id
    WHERE d.visible AND d.view_pwd = ''
)
SELECT '/doc/' || id AS page_key FROM visible
UNION ALL SELECT '/guestbook';
GRANT SELECT ON public.wiki_comment_pages TO wiki_artalk;

-- Artalk 自己拥有这两张表，故需 FORCE。文档重新公开时原有评论可恢复。
ALTER TABLE artalk.atk_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE artalk.atk_pages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wiki_visible ON artalk.atk_pages;
CREATE POLICY wiki_visible ON artalk.atk_pages TO wiki_artalk
    USING (site_name = '知屿 Wiki' AND key IN (SELECT page_key FROM public.wiki_comment_pages));

ALTER TABLE artalk.atk_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE artalk.atk_comments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wiki_visible ON artalk.atk_comments;
CREATE POLICY wiki_visible ON artalk.atk_comments TO wiki_artalk
    USING (site_name = '知屿 Wiki' AND page_key IN (SELECT page_key FROM public.wiki_comment_pages));
COMMIT;
