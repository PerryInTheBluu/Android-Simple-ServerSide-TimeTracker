CREATE TABLE IF NOT EXISTS alarms (
    id VARCHAR PRIMARY KEY,
    user_id VARCHAR NOT NULL,
    label VARCHAR NOT NULL DEFAULT '',
    fire_at TIMESTAMPTZ NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    bib_mode BOOLEAN NOT NULL DEFAULT TRUE,
    status VARCHAR NOT NULL DEFAULT 'scheduled',
    snooze_count INTEGER NOT NULL DEFAULT 0,
    fired_at TIMESTAMPTZ,
    ring_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS ix_alarms_user_due
    ON alarms (user_id, enabled, status, fire_at);

CREATE TABLE IF NOT EXISTS pomodoro_cycles (
    id VARCHAR PRIMARY KEY,
    user_id VARCHAR NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ,
    work_min INTEGER NOT NULL DEFAULT 25,
    break_min INTEGER NOT NULL DEFAULT 5,
    phase VARCHAR NOT NULL DEFAULT 'work',
    phase_started_at TIMESTAMPTZ NOT NULL,
    phase_ends_at TIMESTAMPTZ NOT NULL,
    extra_break_min INTEGER NOT NULL DEFAULT 0,
    aborted BOOLEAN NOT NULL DEFAULT FALSE,
    activity_id VARCHAR,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_pomodoro_cycles_user_started
    ON pomodoro_cycles (user_id, started_at);
