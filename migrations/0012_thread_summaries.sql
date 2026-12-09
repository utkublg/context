-- AI summaries of work threads (Pro). An hourly pass on Workers AI writes a short "story so far"
-- and a one-line status for threads with enough history, shown by resume and on /work.
ALTER TABLE threads ADD COLUMN summary TEXT;
ALTER TABLE threads ADD COLUMN summary_line TEXT;
ALTER TABLE threads ADD COLUMN summary_at TEXT;     -- when the model wrote it
ALTER TABLE threads ADD COLUMN summary_until TEXT;  -- the newest checkpoint it had read
