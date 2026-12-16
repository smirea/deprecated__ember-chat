ALTER TABLE users ADD COLUMN ai_owner TEXT;
CREATE UNIQUE INDEX personal_ai_owner ON users(ai_owner) WHERE ai_owner IS NOT NULL;

CREATE TABLE personal_ai (
  owner_id TEXT PRIMARY KEY REFERENCES users(id),
  id TEXT NOT NULL UNIQUE,
  seed TEXT NOT NULL,
  handle TEXT UNIQUE,
  claim TEXT UNIQUE,
  expires INTEGER,
  connected_at TEXT
);
INSERT INTO personal_ai (owner_id, id, seed)
SELECT id, lower(hex(randomblob(8))), hex(randomblob(32)) FROM users WHERE role <> 2 AND guest = 0;
