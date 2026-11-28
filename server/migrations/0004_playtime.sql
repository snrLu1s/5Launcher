-- Time each member spent on the group's profile, and of that, in the same lobby as other members.
CREATE TABLE playtime (
    group_id TEXT NOT NULL,
    user_id  TEXT NOT NULL,
    seconds  INTEGER NOT NULL DEFAULT 0,
    together INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, user_id)
);
