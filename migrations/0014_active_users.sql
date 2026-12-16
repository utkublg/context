-- 1. Indexes for memories' self-referencing foreign keys. D1 enforces foreign keys, so deleting a
-- memory looks for rows whose supersedes_id or superseded_by points at it. Without these indexes
-- that is a full scan of memories (every user's) per deleted row, twice: on 2026-12-16 one user's
-- deletes read 4M rows in an hour, with only 1,580 memories in the table.
CREATE INDEX memories_supersedes ON memories (supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX memories_superseded_by ON memories (superseded_by) WHERE superseded_by IS NOT NULL;

-- 2. One row per user per UTC day on which any AI app read or wrote their memories, for daily,
-- weekly and monthly active users on /stats. user_apps.used_at only keeps the latest use.
-- Written by recordUse at most once an hour per app. Not a foreign key, like user_apps.
CREATE TABLE user_days (
  day     TEXT NOT NULL,                  -- 'YYYY-MM-DD', UTC
  user_id TEXT NOT NULL,
  PRIMARY KEY (day, user_id)
) WITHOUT ROWID;

-- Best-effort backfill: the last use of each app, and days on which an AI app saved or edited a
-- memory (batches of more than 50 rows at once are imports, as in 0008_funnel.sql).
INSERT OR IGNORE INTO user_days (day, user_id)
SELECT substr(used_at, 1, 10), user_id FROM user_apps WHERE used_at IS NOT NULL;

-- One pass with GROUP BY: a correlated COUNT per row read ~500k rows on prod.
INSERT OR IGNORE INTO user_days (day, user_id)
SELECT substr(created_at, 1, 10), user_id FROM (
  SELECT user_id, created_at, COUNT(*) AS n FROM memories
  WHERE source IN ('ChatGPT', 'Claude', 'Gemini', 'Grok') GROUP BY user_id, created_at
) WHERE n <= 50;

INSERT OR IGNORE INTO user_days (day, user_id)
SELECT substr(updated_at, 1, 10), user_id FROM memories WHERE edited_by IN ('ChatGPT', 'Claude', 'Gemini', 'Grok');
