-- The daily cron looks for vectors to delete (pruneVectors in src/semantic.ts). These let it go
-- straight to the rows that have one, instead of reading both tables. Only rows with a vector are
-- in them, so they cost nothing when a memory or checkpoint is saved.
CREATE INDEX memories_embedded ON memories (status, user_id) WHERE embedded_with IS NOT NULL;
CREATE INDEX checkpoints_embedded ON checkpoints (user_id) WHERE embedded_with IS NOT NULL;
