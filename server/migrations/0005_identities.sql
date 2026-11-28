-- Accounts are now Telegram or Discord identities; nickname-only accounts can link one later.
CREATE TABLE identities (
    provider   TEXT NOT NULL CHECK (provider IN ('telegram', 'discord')),
    subject    TEXT NOT NULL,
    user_id    TEXT NOT NULL REFERENCES users(id),
    name       TEXT NOT NULL,
    avatar     TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_by_user ON identities(user_id);

-- A sign-in in progress: the browser half finishes it, the launcher picks the token up once.
CREATE TABLE logins (
    id         TEXT PRIMARY KEY,
    state      TEXT NOT NULL UNIQUE,
    provider   TEXT NOT NULL,
    verifier   TEXT NOT NULL,
    link_user  TEXT,
    status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
    token      TEXT,
    message    TEXT,
    created_at INTEGER NOT NULL
);

ALTER TABLE users ADD COLUMN avatar TEXT;
