-- Threads: a piece of ongoing work ("Grok import for Context", "Japan trip") that the user moves
-- between AI apps. Assistants append checkpoints to a thread (where the work stands, decisions,
-- next steps, exact strings worth keeping), and the next app resumes from the latest one.
-- A thread is either active or done. "Dormant" is not stored: it's an active thread with no
-- checkpoint for a while, worked out when reading.
CREATE TABLE threads (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  title      TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done')),
  -- Compaction: checkpoints that fall out of resume's window are folded into this one JSON body
  -- (goal, decisions, verbatim, artifacts...), so resume never loses them. carried_until is the
  -- newest checkpoint folded in. Free then deletes those checkpoints; Pro keeps them as history.
  carried       TEXT,
  carried_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX threads_user_updated ON threads (user_id, status, updated_at);

-- Checkpoints are only ever appended. body is JSON (goal, state, decisions, open_questions,
-- next_steps, verbatim, artifacts); see src/threads.ts. Free accounts keep the newest few per
-- thread (older ones live on in threads.carried), Pro keeps them all.
CREATE TABLE checkpoints (
  id         TEXT PRIMARY KEY,
  thread_id  TEXT NOT NULL REFERENCES threads(id),
  user_id    TEXT NOT NULL REFERENCES users(id),
  source     TEXT NOT NULL,              -- the app that wrote it: 'ChatGPT', 'Claude', an API key's name
  body       TEXT NOT NULL,
  folded     INTEGER NOT NULL DEFAULT 0, -- 1 once its contents are in threads.carried (Pro keeps the row)
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX checkpoints_thread_created ON checkpoints (thread_id, created_at);
CREATE INDEX checkpoints_user ON checkpoints (user_id);
