-- 停服并备份后执行。只给用户 1 的旧图片引用补上所属用户编号。
BEGIN;

UPDATE wiki.books SET cover = replace(cover, '/api/assets/book-cover/', '/api/assets/book-cover/1-')
WHERE user_id = 1 AND cover ~ '^/api/assets/book-cover/[A-Z2-7]+[.]';

UPDATE wiki.categories SET cover = replace(cover, '/api/assets/category-cover/', '/api/assets/category-cover/1-')
WHERE user_id = 1 AND cover ~ '^/api/assets/category-cover/[A-Z2-7]+[.]';

UPDATE wiki.users SET avatar = replace(avatar, '/api/assets/profile-avatar/', '/api/assets/profile-avatar/1-')
WHERE id = 1 AND avatar ~ '^/api/assets/profile-avatar/[A-Z2-7]+[.]';

UPDATE wiki.users SET banner = replace(banner, '/api/assets/profile-banner/', '/api/assets/profile-banner/1-')
WHERE id = 1 AND banner ~ '^/api/assets/profile-banner/[A-Z2-7]+[.]';

UPDATE wiki.site_settings SET icon = replace(icon, '/api/assets/site-icon/', '/api/assets/site-icon/1-')
WHERE icon ~ '^/api/assets/site-icon/[A-Z2-7]+[.]';

COMMIT;
