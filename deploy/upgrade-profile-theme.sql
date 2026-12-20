ALTER TABLE wiki.users ADD COLUMN IF NOT EXISTS theme_color varchar(10) NOT NULL DEFAULT 'blue'
    CHECK (theme_color IN ('blue', 'orange', 'pink', 'green'));
