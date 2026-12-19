CREATE TABLE IF NOT EXISTS sync_app_config (
    id VARCHAR NOT NULL,
    user_id VARCHAR NOT NULL,
    entity_type VARCHAR NOT NULL,
    data TEXT NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, entity_type, id)
);

CREATE INDEX IF NOT EXISTS ix_sync_app_config_user_updated
    ON sync_app_config (user_id, updated_at);
