CREATE TABLE IF NOT EXISTS rsvps (
    id         TEXT PRIMARY KEY,
    edit_key   TEXT NOT NULL,
    name       TEXT NOT NULL,
    coming     TEXT NOT NULL CHECK (coming IN ('yes', 'maybe', 'no')),
    party_size INTEGER,
    kind       TEXT,
    item       TEXT,
    tease      TEXT,
    allergens  TEXT,
    avoid      TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Failed code attempts, for slowing down guessing.
CREATE TABLE IF NOT EXISTS auth_fails (
    ip TEXT NOT NULL,
    at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_fails_ip_at ON auth_fails (ip, at);
