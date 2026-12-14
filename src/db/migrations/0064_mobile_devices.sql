CREATE TABLE mobile_devices (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  last_seen INTEGER NOT NULL
);
