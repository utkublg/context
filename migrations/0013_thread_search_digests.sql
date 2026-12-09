-- Search by meaning across work threads (Pro): each checkpoint gets a vector in the
-- context-threads Vectorize index, like memories do in context-memories. embedded_with is the
-- embedding model of that vector, or null if it has none yet. See src/thread-search.ts.
ALTER TABLE checkpoints ADD COLUMN embedded_with TEXT;

-- Weekly digest (Pro): what the user worked on across their apps in one week (Monday to Sunday,
-- UTC), shown on /work. body is JSON; see src/digest.ts. Deleted with the account.
CREATE TABLE digests (
  user_id    TEXT NOT NULL REFERENCES users(id),
  week       TEXT NOT NULL, -- the Monday the week starts on, YYYY-MM-DD
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (user_id, week)
) WITHOUT ROWID;
