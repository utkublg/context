import { pinStatement, type ProjectFact } from "./handoffs";
import { newId, type Plan } from "./memories";

// Threads carry ongoing work between AI apps. A memory is one sentence about the user; a
// checkpoint is a structured snapshot of where one piece of work stands, written for an
// assistant that has never seen the conversation it came from. See migrations/0011_threads.sql.

/** Free keeps the newest few checkpoints of each thread; Pro keeps the whole timeline. */
export const FREE_CHECKPOINTS_PER_THREAD = 5;
/** resume reads this many newest checkpoints on Pro; older ones reach it through the carried record. */
export const PRO_RESUME_WINDOW = 20;
/** The carried record is capped too: past this, its oldest entries are dropped. */
export const MAX_CARRIED_CHARS = 16_000;
/** Fair-use backstop against runaway assistants, far above what a person writes. */
export const MAX_CHECKPOINTS = 5_000;
/** A checkpoint is a snapshot, not a transcript: the whole body, as JSON, stays under this. */
export const MAX_BODY_CHARS = 8_000;
/** An active thread with no checkpoint for this long drops out of "Active work". */
export const DORMANT_DAYS = 14;
/** What resume returns stays under this, so it fits comfortably in any app's context. */
const RESUME_CHARS = 14_000;

export interface CheckpointBody {
  goal?: string;
  state: string;
  decisions?: string[];
  open_questions?: string[];
  next_steps?: string[];
  verbatim?: { label?: string; text: string }[];
  artifacts?: string[];
}

export interface Thread {
  id: string;
  user_id: string;
  title: string;
  status: "active" | "done";
  /** JSON CheckpointBody folded from checkpoints older than resume's window; see compact(). */
  carried?: string | null;
  carried_until?: string | null;
  /** Pro: the AI summary (src/summaries.ts), its one-line status, and the newest checkpoint it read. */
  summary?: string | null;
  summary_line?: string | null;
  summary_until?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Checkpoint {
  id: string;
  thread_id: string;
  source: string;
  body: CheckpointBody;
  created_at: string;
}

/** A thread with its newest checkpoint, for lists. */
export interface ThreadSummary extends Thread {
  checkpoints: number;
  last_source: string | null;
  last_body: CheckpointBody | null;
}

const now = () => new Date().toISOString();

// --- Secrets ---------------------------------------------------------------------
// verbatim invites pasting commands and config, so known key shapes are redacted before saving.
// This is a backstop, not a guarantee: the tool descriptions also tell assistants not to save them.

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, // OpenAI, Anthropic (sk-ant-…)
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g, // Stripe
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g // JWTs
];

// "API_KEY=…", "password: …": only when the value looks like a credential (long, letters and
// digits), so prose like "the secret: keep it simple" survives.
const ASSIGNMENT = /\b((?:[A-Za-z_]*(?:password|passwd|secret|api[_-]?key|token|access[_-]?key)[A-Za-z_]*)\s*[:=]\s*["']?)([^\s"',]{12,})/gi;
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/g;

export function scrubSecrets(s: string): string {
  let out = s;
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[redacted]");
  out = out.replace(BEARER, "$1[redacted]");
  return out.replace(ASSIGNMENT, (whole, key: string, value: string) =>
    /[A-Za-z]/.test(value) && /\d/.test(value) ? `${key}[redacted]` : whole
  );
}

/** Trims, drops empty entries and redacts secrets in every field. */
export function cleanBody(b: CheckpointBody): CheckpointBody {
  const str = (s: string) => scrubSecrets(s.trim());
  const list = (xs?: string[]) => {
    const kept = (xs ?? []).map(str).filter(Boolean);
    return kept.length ? kept : undefined;
  };
  const verbatim = (b.verbatim ?? [])
    .map((v) => ({ ...(v.label?.trim() ? { label: str(v.label) } : {}), text: scrubSecrets(v.text) }))
    .filter((v) => v.text.trim());
  return {
    ...(b.goal?.trim() ? { goal: str(b.goal) } : {}),
    state: str(b.state),
    decisions: list(b.decisions),
    open_questions: list(b.open_questions),
    next_steps: list(b.next_steps),
    verbatim: verbatim.length ? verbatim : undefined,
    artifacts: list(b.artifacts)
  };
}

export function bodySize(b: CheckpointBody): number {
  return JSON.stringify(b).length;
}

// --- Reading ------------------------------------------------------------------------

export function isDormant(t: Pick<Thread, "status" | "updated_at">, at = Date.now()): boolean {
  return t.status === "active" && at - Date.parse(t.updated_at) > DORMANT_DAYS * 86_400_000;
}

export async function getThread(db: D1Database, userId: string, id: string): Promise<Thread | null> {
  return db.prepare(`SELECT * FROM threads WHERE id = ? AND user_id = ?`).bind(id, userId).first<Thread>();
}

type SummaryRow = Thread & { checkpoints: number; last_source: string | null; last_body: string | null };

const SUMMARY_SELECT = `SELECT t.*,
      (SELECT COUNT(*) FROM checkpoints c WHERE c.thread_id = t.id) AS checkpoints,
      (SELECT source FROM checkpoints c WHERE c.thread_id = t.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last_source,
      (SELECT body FROM checkpoints c WHERE c.thread_id = t.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last_body
    FROM threads t`;

const toSummary = (r: SummaryRow): ThreadSummary => ({ ...r, last_body: r.last_body ? (JSON.parse(r.last_body) as CheckpointBody) : null });

/** Threads newest first, each with its latest checkpoint. status "open" means active and not dormant. */
export async function listThreads(
  db: D1Database,
  userId: string,
  status: "open" | "active" | "done" | "all" = "all",
  limit = 20
): Promise<ThreadSummary[]> {
  const where = status === "all" ? "" : status === "done" ? `AND t.status = 'done'` : `AND t.status = 'active'`;
  const dormantCut = new Date(Date.now() - DORMANT_DAYS * 86_400_000).toISOString();
  const fresh = status === "open" ? `AND t.updated_at >= ?` : "";
  const sql = `${SUMMARY_SELECT} WHERE t.user_id = ? ${where} ${fresh} ORDER BY t.updated_at DESC LIMIT ?`;
  const args: unknown[] = status === "open" ? [userId, dormantCut, limit] : [userId, limit];
  return (await db.prepare(sql).bind(...args).all<SummaryRow>()).results.map(toSummary);
}

/** The given threads with their latest checkpoint, in the order of ids. */
export async function threadSummaries(db: D1Database, userId: string, ids: string[]): Promise<ThreadSummary[]> {
  const rows: SummaryRow[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const sql = `${SUMMARY_SELECT} WHERE t.user_id = ? AND t.id IN (${chunk.map(() => "?").join(", ")})`;
    rows.push(...(await db.prepare(sql).bind(userId, ...chunk).all<SummaryRow>()).results);
  }
  const byId = new Map(rows.map((r) => [r.id, toSummary(r)]));
  return ids.map((id) => byId.get(id)).filter((t): t is ThreadSummary => !!t);
}

// Checkpoint bodies are JSON, so their keys would match every search for these words.
const SEARCH_STOPWORDS = new Set(
  "the and for with from that this what where when which who how was were are has have had not but you your our its into about then than them they their there here can could would should will just also some any all".split(" ")
    .concat("goal state decision decisions open question questions next step steps verbatim label text artifact artifacts".split(" "))
);

/** The words a keyword search looks for: at most 8, three letters or more. */
export function searchWords(query: string): string[] {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !SEARCH_STOPWORDS.has(w));
  return [...new Set(words)].slice(0, 8);
}

/**
 * Keyword search over everything a thread holds: title, AI summary, carried record and every
 * checkpoint. A thread needs most of the words (all of them for one or two), and ranks by how many
 * it has, then active before done, then newest. Ids only, best first.
 */
export async function keywordThreads(db: D1Database, userId: string, query: string, limit = 10): Promise<string[]> {
  const words = searchWords(query);
  if (words.length === 0) return [];
  const need = words.length <= 2 ? words.length : Math.ceil(words.length / 2);
  // ?1 is the user, ?2.. the words; one parameter per word, used four times.
  const hit = (n: number) =>
    `(CASE WHEN lower(t.title) LIKE ?${n} OR lower(coalesce(t.summary, '')) LIKE ?${n} OR lower(coalesce(t.carried, '')) LIKE ?${n}
       OR EXISTS (SELECT 1 FROM checkpoints c WHERE c.thread_id = t.id AND lower(c.body) LIKE ?${n}) THEN 1 ELSE 0 END)`;
  const hits = words.map((_, i) => hit(i + 2)).join(" + ");
  const sql = `SELECT id FROM (
      SELECT t.id, t.status, t.updated_at, ${hits} AS hits FROM threads t WHERE t.user_id = ?1
    ) WHERE hits >= ${need} ORDER BY hits DESC, status = 'done', updated_at DESC LIMIT ${Math.floor(limit)}`;
  const { results } = await db.prepare(sql).bind(userId, ...words.map((w) => `%${w}%`)).all<{ id: string }>();
  return results.map((r) => r.id);
}

/**
 * Finds threads by a few words of their title. An exact title wins outright; otherwise every
 * word must appear. Active threads come before finished ones, newest first.
 */
export async function findThreads(db: D1Database, userId: string, query: string): Promise<Thread[]> {
  const all = (
    await db
      .prepare(`SELECT * FROM threads WHERE user_id = ? ORDER BY status = 'done', updated_at DESC LIMIT 500`)
      .bind(userId)
      .all<Thread>()
  ).results;
  const q = query.trim().toLowerCase();
  const exact = all.filter((t) => t.title.toLowerCase() === q);
  if (exact.length) return exact;
  const words = q.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  if (words.length === 0) return [];
  return all.filter((t) => {
    const title = t.title.toLowerCase();
    return words.every((w) => title.includes(w));
  });
}

/** Newest first. */
export async function getCheckpoints(db: D1Database, userId: string, threadId: string, limit = 20): Promise<Checkpoint[]> {
  const rows = (
    await db
      .prepare(`SELECT * FROM checkpoints WHERE thread_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .bind(threadId, userId, limit)
      .all<Omit<Checkpoint, "body"> & { body: string }>()
  ).results;
  return rows.map((r) => ({ id: r.id, thread_id: r.thread_id, source: r.source, created_at: r.created_at, body: JSON.parse(r.body) }));
}

// --- Writing ------------------------------------------------------------------------

export type AddResult =
  | { ok: true; thread: Thread; checkpoint: Checkpoint; created: boolean; folded: number }
  | { ok: false; error: string };

/**
 * Appends a checkpoint to a thread: the one named by threadId, else the active thread with this
 * exact title (so two apps saving "Grok import" land in the same place), else a new thread.
 */
export async function addCheckpoint(
  db: D1Database,
  userId: string,
  plan: Plan,
  target: { threadId?: string; title?: string; status?: "active" | "done"; facts?: ProjectFact[] },
  rawBody: CheckpointBody,
  source: string
): Promise<AddResult> {
  const body = cleanBody(rawBody);
  if (!body.state) return { ok: false, error: "state is empty: say where the work stands." };
  if (bodySize(body) > MAX_BODY_CHARS) {
    return {
      ok: false,
      error: `Checkpoint too long (${bodySize(body)} characters; the limit is ${MAX_BODY_CHARS}). Keep state to what the next assistant needs, and put only the exact strings that matter in verbatim.`
    };
  }

  const count = await db.prepare(`SELECT COUNT(*) AS n FROM checkpoints WHERE user_id = ?`).bind(userId).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_CHECKPOINTS) {
    return { ok: false, error: `Context limit reached: fair use allows up to ${MAX_CHECKPOINTS.toLocaleString("en")} checkpoints per account. Delete finished threads on the Context website.` };
  }

  let thread: Thread | null = null;
  if (target.threadId) {
    thread = await getThread(db, userId, target.threadId);
    if (!thread) return { ok: false, error: `No thread with id ${target.threadId}. Call list_threads for current ids, or pass a title to start one.` };
  } else {
    const title = target.title?.trim().replace(/\s+/g, " ");
    if (!title) return { ok: false, error: "Pass thread_id to add to an existing thread, or a title to start one." };
    thread = await db
      .prepare(`SELECT * FROM threads WHERE user_id = ? AND status = 'active' AND lower(title) = lower(?) ORDER BY updated_at DESC LIMIT 1`)
      .bind(userId, title)
      .first<Thread>();
    if (!thread) {
      const ts = now();
      thread = { id: newId(), user_id: userId, title: scrubSecrets(title), status: "active", created_at: ts, updated_at: ts };
      return write(db, plan, thread, body, source, target.status, true, target.facts);
    }
  }
  return write(db, plan, thread, body, source, target.status, false, target.facts);
}

async function write(
  db: D1Database,
  plan: Plan,
  thread: Thread,
  body: CheckpointBody,
  source: string,
  status: "active" | "done" | undefined,
  created: boolean,
  facts: ProjectFact[] = []
): Promise<AddResult> {
  const ts = now();
  const checkpoint: Checkpoint = { id: newId(), thread_id: thread.id, source, body, created_at: ts };
  const newStatus = status ?? (created ? "active" : thread.status);
  const stmts: D1PreparedStatement[] = [];
  if (created) {
    stmts.push(
      db
        .prepare(`INSERT INTO threads (id, user_id, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(thread.id, thread.user_id, thread.title, newStatus, thread.created_at, ts)
    );
  } else {
    stmts.push(db.prepare(`UPDATE threads SET status = ?, updated_at = ? WHERE id = ?`).bind(newStatus, ts, thread.id));
  }
  stmts.push(
    db
      .prepare(`INSERT INTO checkpoints (id, thread_id, user_id, source, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(checkpoint.id, thread.id, thread.user_id, source, JSON.stringify(body), ts)
  );
  stmts.push(...facts.map(f => pinStatement(db, thread.id, f, plan)));
  stmts.push(db.prepare("INSERT OR IGNORE INTO handoff_days VALUES (?,date('now'),'save')").bind(thread.user_id));
  await db.batch(stmts);
  const folded = await compact(db, plan, thread.id);
  return { ok: true, thread: { ...thread, status: newStatus, updated_at: ts }, checkpoint, created, folded };
}

/** The newest checkpoints of thread ?1, ?2 of them; rowid breaks ties between equal timestamps. */
const WINDOW_IDS = `SELECT id FROM checkpoints WHERE thread_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2`;

export const resumeWindow = (plan: Plan) => (plan === "pro" ? PRO_RESUME_WINDOW : FREE_CHECKPOINTS_PER_THREAD);

/**
 * Folds checkpoints that have fallen out of resume's window into the thread's carried record,
 * so their goal, decisions, verbatim strings and artifacts still reach resume. Free then deletes
 * them; Pro keeps them for the timeline. Also catches up after a plan change: a lapsed Pro
 * account's extra checkpoints are folded and deleted on its next write. Returns how many
 * checkpoints were folded in.
 */
export async function compact(db: D1Database, plan: Plan, threadId: string): Promise<number> {
  const window = resumeWindow(plan);
  const thread = await db
    .prepare(`SELECT carried, carried_until FROM threads WHERE id = ?`)
    .bind(threadId)
    .first<{ carried: string | null; carried_until: string | null }>();
  if (!thread) return 0;
  const old = (
    await db
      .prepare(
        `SELECT * FROM checkpoints WHERE thread_id = ?1 AND folded = 0 AND id NOT IN (${WINDOW_IDS})
         ORDER BY created_at DESC, rowid DESC`
      )
      .bind(threadId, window)
      .all<Omit<Checkpoint, "body"> & { body: string }>()
  ).results.map((r) => ({ ...r, body: JSON.parse(r.body) as CheckpointBody }));

  const stmts: D1PreparedStatement[] = [];
  let until = thread.carried_until;
  if (old.length) {
    const prior = thread.carried ? [carriedCheckpoint(threadId, thread.carried, thread.carried_until!)] : [];
    const body = capCarried(foldBody([...old, ...prior]));
    until = old[0].created_at;
    stmts.push(db.prepare(`UPDATE threads SET carried = ?, carried_until = ? WHERE id = ?`).bind(JSON.stringify(body), until, threadId));
    // D1 allows 100 bound parameters per query, and a lapsed Pro thread can fold hundreds at once.
    for (let i = 0; i < old.length; i += 90) {
      const ids = old.slice(i, i + 90).map((c) => c.id);
      stmts.push(db.prepare(`UPDATE checkpoints SET folded = 1 WHERE id IN (${ids.map(() => "?").join(", ")})`).bind(...ids));
    }
  }
  // Free keeps only the window; everything older is folded into carried by now.
  if (plan === "free") {
    // A lapsed Pro account's checkpoints can still have search vectors; queue them for removal.
    stmts.push(
      db
        .prepare(`INSERT OR IGNORE INTO vector_tombstones (id) SELECT id FROM checkpoints WHERE thread_id = ?1 AND folded = 1 AND embedded_with IS NOT NULL AND id NOT IN (${WINDOW_IDS})`)
        .bind(threadId, window)
    );
    stmts.push(db.prepare(`DELETE FROM checkpoints WHERE thread_id = ?1 AND folded = 1 AND id NOT IN (${WINDOW_IDS})`).bind(threadId, window));
  }
  if (stmts.length) await db.batch(stmts);
  return old.length;
}

export const CARRIED_ID = "carried";

/** The carried record, shown to mergeCheckpoints as the thread's oldest checkpoint. */
export function carriedCheckpoint(threadId: string, carried: string, until: string): Checkpoint {
  return { id: CARRIED_ID, thread_id: threadId, source: "earlier checkpoints", body: JSON.parse(carried), created_at: until };
}

function foldBody(cps: Checkpoint[]): CheckpointBody {
  const m = mergeCheckpoints(cps);
  return {
    ...(m.goal ? { goal: m.goal.value as string } : {}),
    state: m.latest.body.state,
    next_steps: m.next_steps?.value as string[] | undefined,
    open_questions: m.open_questions?.value as string[] | undefined,
    decisions: m.decisions.length ? m.decisions : undefined,
    verbatim: m.verbatim.length ? m.verbatim : undefined,
    artifacts: m.artifacts.length ? m.artifacts : undefined
  };
}

/** Lists are newest first, so the cap drops from their ends, longest list first. */
function capCarried(b: CheckpointBody): CheckpointBody {
  const out = { ...b, decisions: b.decisions && [...b.decisions], verbatim: b.verbatim && [...b.verbatim], artifacts: b.artifacts && [...b.artifacts] };
  const size = (xs?: unknown[]) => (xs ? JSON.stringify(xs).length : 0);
  while (bodySize(out) > MAX_CARRIED_CHARS) {
    const lists = [out.verbatim, out.decisions, out.artifacts].filter((xs) => xs && xs.length) as unknown[][];
    if (!lists.length) break;
    lists.sort((a, b) => size(b) - size(a))[0].pop();
  }
  return out;
}

/** The user marks a thread done or reopens it. */
export async function setThreadStatus(db: D1Database, userId: string, id: string, status: "active" | "done"): Promise<boolean> {
  const res = await db.prepare(`UPDATE threads SET status = ? WHERE id = ? AND user_id = ?`).bind(status, id, userId).run();
  return (res.meta.changes ?? 0) > 0;
}

/** Permanently deletes a thread and all its checkpoints. */
export async function deleteThread(db: D1Database, userId: string, id: string): Promise<boolean> {
  const results = await db.batch([
    // Their search vectors (Pro) are removed from Vectorize by the daily cron.
    db.prepare(`INSERT OR IGNORE INTO vector_tombstones (id) SELECT id FROM checkpoints WHERE thread_id = ? AND user_id = ? AND embedded_with IS NOT NULL`).bind(id, userId),
    db.prepare(`DELETE FROM checkpoints WHERE thread_id = ? AND user_id = ?`).bind(id, userId),
    db.prepare(`DELETE FROM threads WHERE id = ? AND user_id = ?`).bind(id, userId)
  ]);
  return (results[2]?.meta.changes ?? 0) > 0;
}

/** Every thread with all its checkpoints (oldest first), for the JSON export. */
export async function exportThreads(db: D1Database, userId: string) {
  const [threads, cps, facts] = await Promise.all([
    db.prepare(`SELECT * FROM threads WHERE user_id = ? ORDER BY updated_at DESC`).bind(userId).all<Thread>(),
    db
      .prepare(`SELECT id, thread_id, source, body, created_at FROM checkpoints WHERE user_id = ? ORDER BY created_at, rowid`)
      .bind(userId)
      .all<{ id: string; thread_id: string; source: string; body: string; created_at: string }>(),
    db.prepare("SELECT f.* FROM project_facts f JOIN threads t ON t.id=f.thread_id WHERE t.user_id=?").bind(userId).all<ProjectFact & {thread_id:string}>()
  ]);
  return threads.results.map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    created_at: t.created_at,
    updated_at: t.updated_at,
    // What older checkpoints left behind once compacted (on Free, those checkpoints are gone).
    carried: t.carried ? { until: t.carried_until, ...(JSON.parse(t.carried) as CheckpointBody) } : null,
    ai_summary: t.summary ? { summary: t.summary, one_line: t.summary_line, written_through: t.summary_until } : null,
    project_facts: facts.results.filter(f => f.thread_id === t.id).map(({label,value,proposed}) => ({label,value,proposed})),
    checkpoints: cps.results
      .filter((c) => c.thread_id === t.id)
      .map((c) => ({ id: c.id, source: c.source, created_at: c.created_at, ...(JSON.parse(c.body) as CheckpointBody) }))
  }));
}

/** A checkpoint as plain text, for the models that read threads (summaries, digests, search). */
export function renderCheckpoint(b: CheckpointBody): string {
  const list = (title: string, xs?: string[]) => (xs?.length ? `${title}:\n${xs.map((x) => `- ${x}`).join("\n")}` : "");
  return [
    b.goal ? `Goal: ${b.goal}` : "",
    `State: ${b.state}`,
    list("Decisions", b.decisions),
    list("Open questions", b.open_questions),
    list("Next steps", b.next_steps),
    b.verbatim?.length ? `Exact text:\n${b.verbatim.map((v) => `${v.label ? `${v.label}: ` : ""}${v.text}`).join("\n")}` : "",
    list("Links and files", b.artifacts)
  ]
    .filter(Boolean)
    .join("\n");
}

// --- Formatting for assistants -------------------------------------------------------
// Every character here lands in the user's context window, so it's markdown without decoration.

const day = (iso: string) => iso.slice(0, 16).replace("T", " ") + " UTC";

function bullets(title: string, xs?: string[]): string {
  return xs?.length ? `**${title}**\n${xs.map((x) => `- ${x}`).join("\n")}` : "";
}

export function statusLabel(t: Thread): string {
  return t.status === "done" ? "done" : isDormant(t) ? "dormant" : "active";
}

/** One line per thread, with what to do next. */
export function formatThreadLine(t: ThreadSummary): string {
  const next = t.last_body?.next_steps?.[0];
  const via = t.last_source ? `, last via ${t.last_source}` : "";
  return `- [${t.id}] ${t.title} (${statusLabel(t)}, updated ${t.updated_at.slice(0, 10)}${via})${next ? ` — next: ${next}` : ""}`;
}

/**
 * The thread as it stands, built from its checkpoints (newest first). A later checkpoint only
 * needs what's new: state is always the latest, goal, next steps and open questions carry over
 * until a checkpoint replaces them, and decisions, verbatim strings and artifacts add up across
 * checkpoints, newest first, with duplicates dropped.
 */
export function mergeCheckpoints(cps: Checkpoint[]) {
  const latest = cps[0];
  const newest = <K extends keyof CheckpointBody>(k: K) => {
    const c = cps.find((c) => c.body[k] && (!Array.isArray(c.body[k]) || (c.body[k] as unknown[]).length));
    return c ? { value: c.body[k]!, from: c === latest ? null : c } : null;
  };
  const union = <T>(pick: (b: CheckpointBody) => T[] | undefined, key: (x: T) => string) => {
    const seen = new Set<string>();
    return cps.flatMap((c) => pick(c.body) ?? []).filter((x) => !seen.has(key(x)) && !!seen.add(key(x)));
  };
  return {
    latest,
    goal: newest("goal"),
    next_steps: newest("next_steps"),
    open_questions: newest("open_questions"),
    decisions: union((b) => b.decisions, (x) => x),
    verbatim: union((b) => b.verbatim, (v) => v.text),
    artifacts: union((b) => b.artifacts, (x) => x)
  };
}

const saved = (c: Checkpoint | null) =>
  !c ? "" : c.id === CARRIED_ID ? " (from earlier checkpoints)" : ` (saved ${day(c.created_at)} via ${c.source})`;
const fence = (v: { label?: string; text: string }) => `${v.label ? `${v.label}:\n` : ""}\`\`\`\n${v.text.replace(/```/g, "ʼʼʼ")}\n\`\`\``;

export function formatResume(t: Thread, checkpoints: Checkpoint[], related: string): string {
  const real = checkpoints.filter((c) => c.id !== CARRIED_ID);
  const apps = [...new Set(real.map((c) => c.source))].join(", ");
  const head = `# ${t.title} [${t.id}]\nStatus: ${statusLabel(t)}. Started ${t.created_at.slice(0, 10)}${apps ? `, worked on in ${apps}` : ""}.`;
  if (checkpoints.length === 0) return `${head}\n\nNo checkpoints saved yet.`;
  const m = mergeCheckpoints(checkpoints);
  const tail = `Continue from the next steps. Don't reopen the decisions above unless the user asks. Save progress with checkpoint and thread_id ${t.id}; it only needs what's new or changed.`;

  // The AI summary (Pro) tells the story; the sections below stay the source of truth.
  const behind = t.summary_until ? real.filter((c) => c.created_at > t.summary_until!).length : 0;
  const story = t.summary
    ? `## Story so far (AI summary${behind ? `, written before the latest ${behind} checkpoint${behind === 1 ? "" : "s"}` : ""})\n${t.summary}`
    : "";
  const fixed = [
    head,
    story,
    `## Where it stands (latest checkpoint, ${day(m.latest.created_at)} via ${m.latest.source})`,
    m.goal ? `**Goal:** ${m.goal.value}${saved(m.goal.from)}` : "",
    `**State:** ${m.latest.body.state}`,
    m.next_steps ? bullets(`Next steps${saved(m.next_steps.from)}`, m.next_steps.value as string[]) : "",
    m.open_questions ? bullets(`Open questions${saved(m.open_questions.from)}`, m.open_questions.value as string[]) : ""
  ].filter(Boolean);
  let budget = RESUME_CHARS - fixed.join("\n\n").length - tail.length - related.length - 200;

  // The rest is cut from its oldest end when the budget runs out, with a note saying so.
  const fit = <T>(xs: T[], render: (x: T) => string) => {
    const kept: string[] = [];
    for (const x of xs) {
      const r = render(x);
      if (r.length + 1 > budget) break;
      kept.push(r);
      budget -= r.length + 1;
    }
    return { kept, dropped: xs.length - kept.length };
  };
  const section = (title: string, f: { kept: string[]; dropped: number }, sep = "\n") =>
    f.kept.length || f.dropped
      ? `**${title}**\n${f.kept.join(sep)}${f.dropped ? `${f.kept.length ? sep : ""}(${f.dropped} older left out for length)` : ""}`
      : "";

  const decisions = section("Decisions", fit(m.decisions, (d) => `- ${d}`));
  const verbatim = section("Verbatim (exact; quote these as they are)", fit(m.verbatim, fence));
  const artifacts = section("Artifacts", fit(m.artifacts, (a) => `- ${a}`));
  const earlier = real.slice(1);
  const timeline = fit(earlier, (c) => {
    const state = c.body.state.length > 300 ? c.body.state.slice(0, 300) + "…" : c.body.state;
    return `- ${day(c.created_at)}, via ${c.source}: ${state}`;
  });
  const parts = [
    ...fixed,
    decisions,
    verbatim,
    artifacts,
    timeline.kept.length ? `## Earlier checkpoints (newest first, in brief)\n${timeline.kept.join("\n")}` : "",
    related ? `## Related memories\n${related}` : "",
    tail
  ];
  return parts.filter(Boolean).join("\n\n");
}
