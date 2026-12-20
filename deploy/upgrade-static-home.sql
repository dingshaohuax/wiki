BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE wiki.site_settings DROP COLUMN IF EXISTS title, DROP COLUMN IF EXISTS subtitle;
COMMIT;
