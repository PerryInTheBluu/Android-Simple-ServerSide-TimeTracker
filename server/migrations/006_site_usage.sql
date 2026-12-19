-- Version 6: per-site, per-day, per-device active usage tracking (e.g. YouTube & YouTube Shorts).
CREATE TABLE IF NOT EXISTS site_usage_daily (
    user_id TEXT NOT NULL REFERENCES users(id),
    site TEXT NOT NULL,
    usage_date TEXT NOT NULL,
    device_id TEXT NOT NULL DEFAULT 'default',
    watched_seconds INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, site, usage_date, device_id)
);

CREATE INDEX IF NOT EXISTS ix_site_usage_daily_user_date
    ON site_usage_daily(user_id, usage_date);
CREATE INDEX IF NOT EXISTS ix_site_usage_daily_user_site_date
    ON site_usage_daily(user_id, site, usage_date);
