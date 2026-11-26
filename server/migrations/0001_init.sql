CREATE TABLE users (
    id         TEXT PRIMARY KEY,
    nickname   TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE devices (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id),
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_seen  INTEGER NOT NULL
);

CREATE TABLE link_codes (
    code       TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id),
    expires_at INTEGER NOT NULL
);

CREATE TABLE groups (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    owner_id    TEXT NOT NULL REFERENCES users(id),
    invite_code TEXT NOT NULL UNIQUE,
    current_rev INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL
);

CREATE TABLE members (
    group_id  TEXT NOT NULL REFERENCES groups(id),
    user_id   TEXT NOT NULL REFERENCES users(id),
    role      TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, user_id)
);
CREATE INDEX members_by_user ON members(user_id);

CREATE TABLE revisions (
    group_id   TEXT NOT NULL REFERENCES groups(id),
    rev        INTEGER NOT NULL,
    lock_json  TEXT NOT NULL,
    lock_hash  TEXT NOT NULL,
    author_id  TEXT NOT NULL REFERENCES users(id),
    message    TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, rev)
);

CREATE TABLE config_blobs (
    group_id TEXT NOT NULL,
    hash     TEXT NOT NULL,
    body     TEXT NOT NULL,
    PRIMARY KEY (group_id, hash)
);

CREATE TABLE revision_configs (
    group_id TEXT NOT NULL,
    rev      INTEGER NOT NULL,
    path     TEXT NOT NULL,
    hash     TEXT NOT NULL,
    PRIMARY KEY (group_id, rev, path)
);

CREATE TABLE presence (
    group_id   TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    status     TEXT NOT NULL,
    lock_hash  TEXT NOT NULL,
    mods_json  TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, user_id)
);

CREATE TABLE proposals (
    id          TEXT PRIMARY KEY,
    group_id    TEXT NOT NULL REFERENCES groups(id),
    author_id   TEXT NOT NULL REFERENCES users(id),
    package_id  TEXT NOT NULL,
    version     TEXT NOT NULL,
    note        TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('open', 'approved', 'rejected')),
    resolved_by TEXT,
    created_at  INTEGER NOT NULL
);
CREATE INDEX proposals_by_group ON proposals(group_id, status);

CREATE TABLE votes (
    proposal_id TEXT NOT NULL REFERENCES proposals(id),
    user_id     TEXT NOT NULL,
    value       INTEGER NOT NULL CHECK (value IN (-1, 1)),
    PRIMARY KEY (proposal_id, user_id)
);

CREATE TABLE rate_limits (
    key          TEXT PRIMARY KEY,
    window_start INTEGER NOT NULL,
    count        INTEGER NOT NULL
);
