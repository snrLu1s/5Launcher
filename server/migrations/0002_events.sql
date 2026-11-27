-- Group feed: what happened in a group, newest first. Trimmed to the last 500 per group on insert.
CREATE TABLE events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id   TEXT NOT NULL,
    actor_id   TEXT NOT NULL,
    kind       TEXT NOT NULL,
    data_json  TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX events_by_group ON events (group_id, id);
