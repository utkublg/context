// Semantic search (Pro): finds memories by meaning, not just shared words, so "where should I
// eat tonight" finds "Is vegetarian". Embeddings come from Workers AI and live in Vectorize,
// keyed by memory id and tagged with the user id (a metadata index, see README).
//
// Results blend the vector matches with the keyword search everyone gets (reciprocal rank
// fusion), so an exact word match is never lost. Anything that fails, or takes longer than
// MEANING_BUDGET_MS, falls back to keywords.
//
// Memories are embedded lazily: each search embeds the user's active memories that have no
// vector yet (new, edited, or from before Pro) and scores those locally, because Vectorize
// takes a few seconds to make fresh upserts searchable.
import type { Env } from "./env";
import { CATEGORY_LABELS, PLAN_SQL, searchMemories, type Memory } from "./memories";

export const EMBED_MODEL = "@cf/baai/bge-m3"; // multilingual, 1024 dimensions
const EMBED_BATCH = 50;
/** At most this many memories are embedded per search; the rest follow on later searches. */
const EMBED_PER_REQUEST = 300;
/** Cosine similarity below this isn't treated as a match. bge-m3 scores unrelated text around 0.3 to 0.45. */
export const MIN_SIMILARITY = 0.5;
/**
 * The longest a search waits for its whole meaning step: embedding the query and any backlog,
 * and asking Vectorize. After that it answers with keywords, as it does when a call fails.
 * Normally the step takes a small part of this, so a slow day still gets matches by meaning; an
 * assistant that is waiting to answer shouldn't wait much longer for them.
 */
export const MEANING_BUDGET_MS = 2_000;
const RRF_K = 60;

export const semanticAvailable = (env: Pick<Env, "AI" | "VECTORS">): boolean => !!env.AI && !!env.VECTORS;

const embedText = (m: Pick<Memory, "content" | "category">) => `${CATEGORY_LABELS[m.category]}: ${m.content}`;

/**
 * Runs the meaning step of a search, and rejects once its time is up. The step gets the moment
 * that happens: it can't be cancelled, so it must not start saving vectors after that.
 */
export async function withinBudget<T>(step: (deadline: number) => Promise<T>): Promise<T> {
  const deadline = Date.now() + MEANING_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeUp = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${MEANING_BUDGET_MS} ms`)), MEANING_BUDGET_MS);
  });
  try {
    // race() also handles the loser, so a step that fails after the deadline is not an unhandled rejection.
    return await Promise.race([step(deadline), timeUp]);
  } finally {
    clearTimeout(timer);
  }
}

export async function embed(env: Env, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const res = (await env.AI!.run(EMBED_MODEL as any, { text: texts.slice(i, i + EMBED_BATCH) })) as { data?: number[][] };
    if (!res.data || res.data.length !== Math.min(EMBED_BATCH, texts.length - i)) throw new Error("Embedding failed");
    out.push(...res.data);
  }
  return out;
}

/**
 * Embeds rows with their batches side by side, so a search waits for the slowest batch and not for
 * their sum. A batch that fails is left for a later search; throws only if none succeeds.
 */
export async function embedRows<T>(env: Env, rows: T[], text: (row: T) => string): Promise<{ row: T; vector: number[] }[]> {
  const batches: T[][] = [];
  for (let i = 0; i < rows.length; i += EMBED_BATCH) batches.push(rows.slice(i, i + EMBED_BATCH));
  const results = await Promise.allSettled(batches.map((b) => embed(env, b.map(text))));
  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0 && failed.length === batches.length) throw failed[0].reason;
  if (failed.length > 0) console.error(`embedding failed for ${failed.length} of ${batches.length} batches`, failed[0].reason);
  return results.flatMap((r, i) => (r.status === "fulfilled" ? r.value.map((vector, j) => ({ row: batches[i][j], vector })) : []));
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Embeds active memories that have no vector for the current model yet. Saves none after `deadline`. Returns the new vectors. */
export async function embedMissing(env: Env, userId: string, memories: Memory[], deadline = Infinity): Promise<Map<string, number[]>> {
  const todo = memories.filter((m) => m.embedded_with !== EMBED_MODEL).slice(0, EMBED_PER_REQUEST);
  const fresh = new Map<string, number[]>();
  if (todo.length === 0) return fresh;
  const done = await embedRows(env, todo, embedText);
  // Too late: the search has answered. A memory may have changed since, so a later search embeds it.
  if (Date.now() >= deadline) return fresh;
  for (const { row, vector } of done) fresh.set(row.id, vector);
  // Saved before the search answers, so the next search doesn't embed (and pay for) the same memories again.
  await env.VECTORS!.upsert(done.map(({ row, vector }) => ({ id: row.id, values: vector, metadata: { user_id: userId } })));
  // D1 takes at most 100 bound parameters per statement.
  const ids = done.map(({ row }) => row.id);
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    stmts.push(
      env.DB.prepare(`UPDATE memories SET embedded_with = ? WHERE user_id = ? AND id IN (${chunk.map(() => "?").join(", ")})`).bind(
        EMBED_MODEL,
        userId,
        ...chunk
      )
    );
  }
  await env.DB.batch(stmts);
  return fresh;
}

/** Memory ids with their similarity to the query, best first, above MIN_SIMILARITY. */
export async function vectorMatches(env: Env, userId: string, memories: Memory[], query: string, deadline = Infinity): Promise<{ id: string; score: number }[]> {
  // The query goes first: if Workers AI is down, no batch of the backlog is tried.
  const [q] = await embed(env, [query]);
  const [{ matches }, fresh] = await Promise.all([env.VECTORS!.query(q, { topK: 50, filter: { user_id: userId } }), embedMissing(env, userId, memories, deadline)]);
  const active = new Set(memories.map((m) => m.id));
  const scores = new Map<string, number>();
  // Vectorize can still hold vectors of memories that changed since; only active ones count.
  for (const m of matches) if (active.has(m.id) && !fresh.has(m.id)) scores.set(m.id, m.score);
  for (const [id, v] of fresh) scores.set(id, cosine(q, v));
  return [...scores]
    .filter(([, s]) => s >= MIN_SIMILARITY)
    .sort((a, b) => b[1] - a[1])
    .map(([id, score]) => ({ id, score }));
}

/** Keyword and vector results combined by reciprocal rank fusion. */
export function fuse(memories: Memory[], keyword: Memory[], vector: { id: string }[], limit: number): Memory[] {
  const byId = new Map(memories.map((m) => [m.id, m]));
  const score = new Map<string, number>();
  const add = (id: string, rank: number) => score.set(id, (score.get(id) ?? 0) + 1 / (RRF_K + rank));
  keyword.forEach((m, i) => add(m.id, i));
  vector.forEach((v, i) => add(v.id, i));
  return [...score]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => byId.get(id)!)
    .filter(Boolean);
}

/** Pro search: keywords plus meaning. Falls back to keywords alone if Workers AI or Vectorize fails or takes too long. */
export async function hybridSearch(env: Env, userId: string, memories: Memory[], query: string, limit: number): Promise<Memory[]> {
  const keyword = searchMemories(memories, query, 50);
  if (!semanticAvailable(env) || memories.length === 0) return keyword.slice(0, limit);
  try {
    const vector = await withinBudget((deadline) => vectorMatches(env, userId, memories, query, deadline));
    return fuse(memories, keyword, vector, limit);
  } catch (e) {
    console.error("semantic search failed, using keywords", e);
    return keyword.slice(0, limit);
  }
}

/**
 * Selects the rows of free accounts that match `where`. Goes from one account that has such rows to
 * the next (the smallest user_id above the last one), which reads one row per account from the
 * partial indexes of migration 0018. Other rows and other accounts are not read.
 */
const freeAccountVectors = (table: "memories" | "checkpoints", where: string) =>
  `WITH RECURSIVE accounts(id) AS (
     SELECT MIN(user_id) FROM ${table} WHERE ${where}
     UNION ALL
     SELECT (SELECT MIN(user_id) FROM ${table} WHERE ${where} AND user_id > accounts.id) FROM accounts WHERE id IS NOT NULL
   )
   SELECT t.id FROM accounts CROSS JOIN users u ON u.id = accounts.id CROSS JOIN ${table} t ON t.user_id = u.id
   WHERE ${PLAN_SQL} = 'free' AND ${where}`;

/**
 * Daily cron. Deletes vectors that no longer belong to an active memory or a checkpoint of a Pro
 * account: memories and checkpoints deleted from D1 (tombstones, shared by both indexes), old
 * versions and forgotten memories, and everything of accounts that left Pro (they get keyword
 * search, and their deletes don't leave tombstones behind once their vectors are gone).
 */
export async function pruneVectors(env: Env): Promise<void> {
  if (!env.VECTORS && !env.THREAD_VECTORS) return;
  for (let round = 0; round < 20; round++) {
    const ids = async (sql: string) => (await env.DB.prepare(sql).all<{ id: string }>()).results.map((r) => r.id);
    const tomb = await ids(`SELECT id FROM vector_tombstones LIMIT 500`);
    const stale = env.VECTORS
      ? await ids(
          `SELECT id FROM memories WHERE embedded_with IS NOT NULL AND status IN ('superseded', 'forgotten')
           UNION ALL
           SELECT id FROM (${freeAccountVectors("memories", "embedded_with IS NOT NULL AND status = 'active'")})
           LIMIT 500`
        )
      : [];
    const staleCheckpoints = env.THREAD_VECTORS
      ? await ids(`${freeAccountVectors("checkpoints", "embedded_with IS NOT NULL")} LIMIT 500`)
      : [];
    if (tomb.length === 0 && stale.length === 0 && staleCheckpoints.length === 0) return;
    // A tombstone may name a memory or a checkpoint; deleting an id an index doesn't hold is a no-op.
    const memoryIds = [...tomb, ...stale];
    const checkpointIds = [...tomb, ...staleCheckpoints];
    if (env.VECTORS) for (let i = 0; i < memoryIds.length; i += 500) await env.VECTORS.deleteByIds(memoryIds.slice(i, i + 500));
    if (env.THREAD_VECTORS) for (let i = 0; i < checkpointIds.length; i += 500) await env.THREAD_VECTORS.deleteByIds(checkpointIds.slice(i, i + 500));
    const stmts: D1PreparedStatement[] = [];
    const inChunks = (xs: string[], sql: (ph: string) => string) => {
      for (let i = 0; i < xs.length; i += 90) {
        const c = xs.slice(i, i + 90);
        stmts.push(env.DB.prepare(sql(c.map(() => "?").join(", "))).bind(...c));
      }
    };
    inChunks(tomb, (ph) => `DELETE FROM vector_tombstones WHERE id IN (${ph})`);
    inChunks(stale, (ph) => `UPDATE memories SET embedded_with = NULL WHERE id IN (${ph})`);
    inChunks(staleCheckpoints, (ph) => `UPDATE checkpoints SET embedded_with = NULL WHERE id IN (${ph})`);
    await env.DB.batch(stmts);
  }
}
