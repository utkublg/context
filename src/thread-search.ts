// Search across work threads. Everyone gets keywords over everything a thread holds (title, AI
// summary, every checkpoint); Pro adds meaning, so "that login bug from last month" finds the
// thread about "OAuth callback returns 400". Works like memory search (src/semantic.ts): each
// checkpoint gets an embedding in its own Vectorize index (context-threads, keyed by checkpoint
// id, tagged with the user id), the best checkpoint stands for its thread, and the vector and
// keyword rankings are fused. Anything that fails or takes too long falls back to keywords.
//
// Checkpoints are embedded lazily, newest first: on search, and by the hourly cron for Pro
// accounts with a backlog. Fresh vectors are scored locally because Vectorize takes a few
// seconds to make upserts searchable.
import type { Env } from "./env";
import { PLAN_SQL, type Plan } from "./memories";
import { AFTER_EMBED_MS, cosine, embed, EMBED_MODEL, withinBudget } from "./semantic";
import { keywordThreads, renderCheckpoint, threadSummaries, type CheckpointBody, type ThreadSummary } from "./threads";

/** Checkpoints embedded per search; the rest follow on later searches and the cron. */
const EMBED_PER_SEARCH = 100;
/** Accounts the hourly cron embeds a backlog for, EMBED_PER_SEARCH checkpoints each. */
const BACKLOG_USERS_PER_RUN = 20;
/** Characters of a checkpoint that go into its embedding: title, goal and state come first. */
const EMBED_CHARS = 4_000;
/**
 * Cosine similarity below this isn't a match. Same cut-off as memories for now; checkpoints are
 * longer than memories, so check it against real threads before trusting it.
 */
export const MIN_THREAD_SIMILARITY = 0.5;
const RRF_K = 60;

export const threadSearchAvailable = (env: Pick<Env, "AI" | "THREAD_VECTORS">): boolean => !!env.AI && !!env.THREAD_VECTORS;

/** A thread found by search, with the checkpoint that matched best when meaning found it. */
export interface ThreadHit {
  thread: ThreadSummary;
  match?: { created_at: string; source: string; state: string };
}

type Row = { id: string; thread_id: string; source: string; body: string; created_at: string; title: string };

const embedText = (r: Row) => `${r.title}\n${renderCheckpoint(JSON.parse(r.body) as CheckpointBody)}`.slice(0, EMBED_CHARS);

/** Embeds up to `limit` of the user's checkpoints that have no vector yet, newest first, as many as fit before `deadline`. */
export async function embedMissingCheckpoints(env: Env, userId: string, limit = EMBED_PER_SEARCH, deadline = Infinity): Promise<Map<string, { row: Row; vector: number[] }>> {
  const fresh = new Map<string, { row: Row; vector: number[] }>();
  const { results: todo } = await env.DB.prepare(
    `SELECT c.id, c.thread_id, c.source, c.body, c.created_at, t.title FROM checkpoints c JOIN threads t ON t.id = c.thread_id
     WHERE c.user_id = ? AND (c.embedded_with IS NULL OR c.embedded_with != ?)
     ORDER BY c.created_at DESC LIMIT ?`
  )
    .bind(userId, EMBED_MODEL, limit)
    .all<Row>();
  if (todo.length === 0) return fresh;
  const vectors = await embed(env, todo.map(embedText), deadline - AFTER_EMBED_MS);
  // Too late: the search has answered, so a later one (or the cron) embeds these.
  if (Date.now() >= deadline) return fresh;
  const rows = todo.slice(0, vectors.length);
  rows.forEach((r, i) => fresh.set(r.id, { row: r, vector: vectors[i] }));
  await env.THREAD_VECTORS!.upsert(rows.map((r, i) => ({ id: r.id, values: vectors[i], metadata: { user_id: userId } })));
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += 90) {
    const ids = rows.slice(i, i + 90).map((r) => r.id);
    stmts.push(
      env.DB.prepare(`UPDATE checkpoints SET embedded_with = ? WHERE user_id = ? AND id IN (${ids.map(() => "?").join(", ")})`).bind(
        EMBED_MODEL,
        userId,
        ...ids
      )
    );
  }
  await env.DB.batch(stmts);
  return fresh;
}

/** Thread ids by meaning, best first, each with its best-matching checkpoint. */
async function vectorThreads(env: Env, userId: string, query: string, deadline: number): Promise<{ id: string; score: number; match: Row }[]> {
  const [[q], fresh] = await Promise.all([embed(env, [query]), embedMissingCheckpoints(env, userId, EMBED_PER_SEARCH, deadline)]);
  const res = await env.THREAD_VECTORS!.query(q, { topK: 50, filter: { user_id: userId } });
  const scores = new Map<string, number>();
  for (const m of res.matches) if (!fresh.has(m.id)) scores.set(m.id, m.score);
  for (const [id, f] of fresh) scores.set(id, cosine(q, f.vector));
  const ids = [...scores].filter(([, s]) => s >= MIN_THREAD_SIMILARITY).map(([id]) => id);

  // Vectorize can hold vectors of deleted checkpoints until the daily prune; D1 decides what exists.
  const rows = new Map<string, Row>();
  for (const [, f] of fresh) rows.set(f.row.id, f.row);
  const lookup = ids.filter((id) => !rows.has(id));
  for (let i = 0; i < lookup.length; i += 90) {
    const chunk = lookup.slice(i, i + 90);
    const { results } = await env.DB.prepare(
      `SELECT c.id, c.thread_id, c.source, c.body, c.created_at, t.title FROM checkpoints c JOIN threads t ON t.id = c.thread_id
       WHERE c.user_id = ? AND c.id IN (${chunk.map(() => "?").join(", ")})`
    )
      .bind(userId, ...chunk)
      .all<Row>();
    for (const r of results) rows.set(r.id, r);
  }

  const best = new Map<string, { id: string; score: number; match: Row }>();
  for (const id of ids) {
    const r = rows.get(id);
    if (!r) continue;
    const score = scores.get(id)!;
    const prev = best.get(r.thread_id);
    if (!prev || score > prev.score) best.set(r.thread_id, { id: r.thread_id, score, match: r });
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

/** Keyword and meaning rankings of thread ids, combined by reciprocal rank fusion. */
export function fuseThreads(keyword: string[], vector: { id: string }[], limit: number): string[] {
  const score = new Map<string, number>();
  const add = (id: string, rank: number) => score.set(id, (score.get(id) ?? 0) + 1 / (RRF_K + rank));
  keyword.forEach((id, i) => add(id, i));
  vector.forEach((v, i) => add(v.id, i));
  return [...score].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
}

/** Finds threads about `query`: by keywords for everyone, by meaning too on Pro. */
export async function searchThreads(env: Env, userId: string, plan: Plan, query: string, limit = 10): Promise<ThreadHit[]> {
  const keyword = await keywordThreads(env.DB, userId, query, Math.max(limit, 20));
  let ids = keyword.slice(0, limit);
  const matches = new Map<string, Row>();
  if (plan === "pro" && threadSearchAvailable(env) && query.trim()) {
    try {
      const vector = await withinBudget((deadline) => vectorThreads(env, userId, query, deadline));
      for (const v of vector) matches.set(v.id, v.match);
      ids = fuseThreads(keyword, vector, limit);
    } catch (e) {
      console.error("thread search by meaning failed, using keywords", e);
    }
  }
  const threads = await threadSummaries(env.DB, userId, ids);
  return threads.map((thread) => {
    const m = matches.get(thread.id);
    if (!m) return { thread };
    const state = (JSON.parse(m.body) as CheckpointBody).state;
    return { thread, match: { created_at: m.created_at, source: m.source, state: state.length > 240 ? state.slice(0, 240) + "…" : state } };
  });
}

/** Hourly cron: embeds the newest unembedded checkpoints of Pro accounts, so searches find everything. */
export async function embedCheckpointBacklog(env: Env): Promise<void> {
  if (!threadSearchAvailable(env)) return;
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT c.user_id FROM checkpoints c
     WHERE (c.embedded_with IS NULL OR c.embedded_with != ?)
       AND (SELECT ${PLAN_SQL} FROM users WHERE users.id = c.user_id) = 'pro'
     LIMIT ?`
  )
    .bind(EMBED_MODEL, BACKLOG_USERS_PER_RUN)
    .all<{ user_id: string }>();
  for (const { user_id } of results) {
    try {
      await embedMissingCheckpoints(env, user_id);
    } catch (e) {
      console.error("checkpoint embedding failed", e);
    }
  }
}
