-- Metadata of OneDrive items, as last reported by the change feed. Contents are never stored.
CREATE TABLE items (
  row_id INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  drive_id TEXT,
  parent_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER,
  mime_type TEXT,
  quick_xor_hash TEXT,
  child_count INTEGER,
  created_at TEXT,
  modified_at TEXT,
  web_url TEXT,
  e_tag TEXT,
  is_shared INTEGER NOT NULL,
  remote_drive_id TEXT,
  remote_id TEXT,
  deleted_at TEXT,
  -- Last full listing (checkpoints.listing) that returned the item; items a listing misses are gone.
  listing INTEGER NOT NULL
) STRICT;

CREATE INDEX items_parent ON items (parent_id);
CREATE INDEX items_modified ON items (modified_at);

CREATE VIRTUAL TABLE items_fts USING fts5 (name, content = 'items', content_rowid = 'row_id', tokenize = 'unicode61 remove_diacritics 2');

CREATE TRIGGER items_fts_insert AFTER INSERT ON items BEGIN
  INSERT INTO items_fts (rowid, name) VALUES (new.row_id, new.name);
END;
CREATE TRIGGER items_fts_delete AFTER DELETE ON items BEGIN
  INSERT INTO items_fts (items_fts, rowid, name) VALUES ('delete', old.row_id, old.name);
END;
CREATE TRIGGER items_fts_update AFTER UPDATE OF name ON items BEGIN
  INSERT INTO items_fts (items_fts, rowid, name) VALUES ('delete', old.row_id, old.name);
  INSERT INTO items_fts (rowid, name) VALUES (new.row_id, new.name);
END;

-- One row per synced folder (the root for a whole-drive sync).
CREATE TABLE checkpoints (
  folder_id TEXT PRIMARY KEY,
  drive_id TEXT,
  path TEXT NOT NULL,
  -- Where to continue: the next page of a listing, or the next change query.
  link TEXT NOT NULL,
  listing INTEGER NOT NULL,
  is_listing INTEGER NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
