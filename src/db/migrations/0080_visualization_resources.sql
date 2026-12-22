CREATE TABLE visualization_resources (
  id TEXT PRIMARY KEY NOT NULL,
  wiki_id TEXT NOT NULL REFERENCES wikis(id) ON DELETE CASCADE,
  source_key TEXT,
  revision INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX visualization_source_idx ON visualization_resources(wiki_id, source_key);
CREATE INDEX visualization_wiki_idx ON visualization_resources(wiki_id);
CREATE TABLE visualization_revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_id TEXT NOT NULL REFERENCES visualization_resources(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX visualization_revision_idx ON visualization_revisions(resource_id, revision);
ALTER TABLE wiki_page_versions ADD COLUMN visualization_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE wiki_checkpoints ADD COLUMN visualization_seq INTEGER NOT NULL DEFAULT 0;
