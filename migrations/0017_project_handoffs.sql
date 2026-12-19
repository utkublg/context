CREATE TABLE project_facts (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  label TEXT COLLATE NOCASE NOT NULL,
  value TEXT NOT NULL,
  proposed TEXT,
  PRIMARY KEY(thread_id, label)
) WITHOUT ROWID;

CREATE TABLE handoff_days (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('save','same','cross')),
  PRIMARY KEY(user_id, day, action)
) WITHOUT ROWID;

CREATE TABLE handoff_feedback (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  answer TEXT NOT NULL CHECK(answer IN ('nothing','goal','decision','next step','other')),
  PRIMARY KEY(user_id,day)
) WITHOUT ROWID;
