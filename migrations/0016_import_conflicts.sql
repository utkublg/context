-- Conflicts found right after an import: an imported memory that disagrees with one the user
-- already had. They live with the cleanup suggestions (same pending/applied/dismissed flow), as
-- a new kind, but every plan sees them. SQLite can't change a CHECK constraint in place, so the
-- table is rebuilt with the same columns and its rows copied over.
CREATE TABLE cleanup_suggestions_new (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('merge', 'forget', 'conflict')),
  memory_ids  TEXT NOT NULL,               -- JSON array of the memory ids it's about
  content     TEXT,                        -- the merged sentence; null for forget and conflict
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'dismissed')),
  created_at  TEXT NOT NULL,
  resolved_at TEXT
);
INSERT INTO cleanup_suggestions_new (id, user_id, kind, memory_ids, content, reason, status, created_at, resolved_at)
SELECT id, user_id, kind, memory_ids, content, reason, status, created_at, resolved_at FROM cleanup_suggestions;
DROP TABLE cleanup_suggestions;
ALTER TABLE cleanup_suggestions_new RENAME TO cleanup_suggestions;
CREATE INDEX cleanup_user_status ON cleanup_suggestions (user_id, status);
