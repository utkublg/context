// Weekly digest (Pro): what the user worked on across their AI apps last week, shown at the top
// of /work. Built on Monday (UTC) from the week's checkpoints. The facts (which threads moved, in
// which apps, how many checkpoints, what went quiet) are counted here; a model on Workers AI only
// writes the prose: an overview, a line per thread and the week's key decisions. If the model
// fails, the digest is saved without the prose, so nothing is retried every hour.
import type { Env } from "./env";
import { CLEANUP_MODEL } from "./cleanup";
import { PLAN_SQL } from "./memories";
import { renderCheckpoint, scrubSecrets, type CheckpointBody, type Thread } from "./threads";

const DIGEST_MODEL = CLEANUP_MODEL;
/** Digests written per hourly run. Each is one model call. With more accounts than a week of runs
 *  can cover, they take turns: see runDigests. */
const USERS_PER_RUN = 10;
/** Threads a digest covers, most checkpoints first. */
const MAX_THREADS = 12;
/** A thread counts as gone quiet if it was worked on in the weeks before, but not this one. */
const STALLED_LOOKBACK_DAYS = 21;
const MAX_STALLED = 5;
const INPUT_CHARS = 30_000;
/** A model call that hasn't answered by then counts as failed, so it can't hold up everyone else. */
const MODEL_TIMEOUT_MS = 120_000;
const DAY_MS = 86_400_000;

export interface DigestThread {
  id: string;
  title: string;
  status: "active" | "done";
  checkpoints: number;
  apps: string[];
  /** What happened to it this week: the model's line, else the thread's summary line or latest state. */
  progress: string;
}

export interface DigestBody {
  /** Written by the model; null when it failed or Workers AI isn't set up. */
  overview: string | null;
  decisions: string[];
  threads: DigestThread[];
  stalled: { id: string; title: string; updated_at: string }[];
}

export interface Digest extends DigestBody {
  week: string;
  created_at: string;
}

/** The Monday (UTC) of the week `d` falls in, as YYYY-MM-DD. */
export function weekStart(d: Date): string {
  const day = (d.getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/** The last full week: the one a digest written now covers. */
export const digestWeek = (now = new Date()) => weekStart(new Date(now.getTime() - 7 * DAY_MS));

const iso = (week: string, plusDays = 0) => new Date(Date.parse(`${week}T00:00:00.000Z`) + plusDays * DAY_MS).toISOString();

const SCHEMA = {
  type: "object",
  properties: {
    overview: { type: "string" },
    threads: {
      type: "array",
      items: { type: "object", properties: { n: { type: "integer" }, progress: { type: "string" } }, required: ["n", "progress"] }
    },
    decisions: { type: "array", items: { type: "string" } }
  },
  required: ["overview", "threads", "decisions"]
};

const PROMPT = `You write a person's weekly digest of their work. They move work between AI apps (ChatGPT, Claude, Codex, ...), and each app saves checkpoints of where a piece of work stands. The input lists the pieces of work (threads) that had checkpoints during one week, each numbered, with that week's checkpoints oldest first.

Write, addressing the person as "you":
- overview: 2 to 4 sentences. What the week was about, what moved forward, what got finished, and anything left blocked or undecided.
- threads: for each numbered thread, one sentence under 25 words on what happened to it this week, as {n, progress}.
- decisions: the most important decisions made this week, at most 5, each a short sentence with its reason when the checkpoints give one. An empty list if none.

Use only what the checkpoints say. Never invent details, names, numbers or outcomes. Leave out passwords, keys and tokens. Write in the language the checkpoints are written in. Return JSON only.`;

type WeekCheckpoint = { thread_id: string; source: string; body: string; created_at: string };

interface Gathered {
  threads: (Thread & { week: WeekCheckpoint[] })[];
  stalled: DigestBody["stalled"];
}

async function gather(db: D1Database, userId: string, week: string): Promise<Gathered | null> {
  const { results: cps } = await db
    .prepare(`SELECT thread_id, source, body, created_at FROM checkpoints WHERE user_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at, rowid`)
    .bind(userId, iso(week), iso(week, 7))
    .all<WeekCheckpoint>();
  if (cps.length === 0) return null;
  const byThread = new Map<string, WeekCheckpoint[]>();
  for (const c of cps) byThread.set(c.thread_id, [...(byThread.get(c.thread_id) ?? []), c]);
  const ids = [...byThread.keys()].sort((a, b) => byThread.get(b)!.length - byThread.get(a)!.length).slice(0, MAX_THREADS);
  const { results: threads } = await db
    .prepare(`SELECT * FROM threads WHERE user_id = ? AND id IN (${ids.map(() => "?").join(", ")})`)
    .bind(userId, ...ids)
    .all<Thread>();
  const found = new Map(threads.map((t) => [t.id, t]));
  const { results: stalled } = await db
    .prepare(
      `SELECT id, title, updated_at FROM threads WHERE user_id = ? AND status = 'active' AND updated_at >= ? AND updated_at < ?
       ORDER BY updated_at DESC LIMIT ${MAX_STALLED}`
    )
    .bind(userId, iso(week, -STALLED_LOOKBACK_DAYS), iso(week))
    .all<DigestBody["stalled"][number]>();
  return {
    threads: ids.filter((id) => found.has(id)).map((id) => ({ ...found.get(id)!, week: byThread.get(id)! })),
    stalled
  };
}

/** What the model reads: each thread numbered, with the week's checkpoints, newest kept when long. */
export function digestInput(week: string, threads: Gathered["threads"]): string {
  const head = `Week of ${week} (Monday to Sunday, UTC)`;
  const per = Math.floor((INPUT_CHARS - head.length) / Math.max(threads.length, 1));
  const blocks = threads.map((t, i) => {
    const apps = [...new Set(t.week.map((c) => c.source))].join(", ");
    const top = [
      `## [${i + 1}] ${t.title}`,
      `Status: ${t.status === "done" ? "finished" : "in progress"}; ${t.week.length} checkpoint${t.week.length === 1 ? "" : "s"} this week, saved by ${apps}`,
      t.summary_line ? `Where it stood at the last summary: ${t.summary_line}` : ""
    ]
      .filter(Boolean)
      .join("\n");
    let budget = per - top.length;
    const kept: string[] = [];
    for (const c of [...t.week].reverse()) {
      const block = `--- ${c.created_at.slice(0, 16).replace("T", " ")} UTC, saved by ${c.source} ---\n${renderCheckpoint(JSON.parse(c.body) as CheckpointBody)}`;
      if (block.length > budget) break;
      kept.unshift(block);
      budget -= block.length;
    }
    return [top, ...kept].join("\n");
  });
  return [head, ...blocks].join("\n\n");
}

/** Checks the model's answer against the n threads it was given; null if unusable. */
export function validDigest(raw: unknown, n: number): { overview: string; decisions: string[]; progress: Map<number, string> } | null {
  const r = raw as { overview?: unknown; threads?: unknown; decisions?: unknown } | null;
  if (!r || typeof r.overview !== "string") return null;
  const overview = scrubSecrets(r.overview.trim());
  if (overview.length < 20 || overview.length > 1_500) return null;
  const line = (s: unknown) => (typeof s === "string" ? scrubSecrets(s.trim().replace(/\s+/g, " ")) : "");
  const decisions = (Array.isArray(r.decisions) ? r.decisions : [])
    .map(line)
    .filter((d) => d.length >= 3 && d.length <= 300)
    .slice(0, 5);
  const progress = new Map<number, string>();
  for (const t of Array.isArray(r.threads) ? r.threads : []) {
    const k = (t as { n?: unknown })?.n;
    const p = line((t as { progress?: unknown })?.progress);
    if (typeof k === "number" && Number.isInteger(k) && k >= 1 && k <= n && p.length >= 3 && p.length <= 300) progress.set(k, p);
  }
  return { overview, decisions, progress };
}

async function askModel(env: Env, input: string): Promise<unknown> {
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("the model didn't answer in time")), MODEL_TIMEOUT_MS)));
  const call = env.AI!.run(DIGEST_MODEL as any, {
    messages: [
      { role: "system", content: PROMPT },
      { role: "user", content: input }
    ],
    response_format: { type: "json_schema", json_schema: SCHEMA },
    max_tokens: 900,
    temperature: 0.2
  } as any);
  const res = (await Promise.race([call, timeout]).finally(() => clearTimeout(timer))) as { response?: unknown };
  return typeof res.response === "string" ? JSON.parse(res.response) : res.response;
}

const short = (s: string, n = 160) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** Builds one user's digest for `week`; null if they saved no checkpoints that week. */
export async function buildDigest(env: Env, userId: string, week: string): Promise<DigestBody | null> {
  const g = await gather(env.DB, userId, week);
  if (!g) return null;
  let ai: ReturnType<typeof validDigest> = null;
  if (env.AI) {
    try {
      ai = validDigest(await askModel(env, digestInput(week, g.threads)), g.threads.length);
    } catch (e) {
      console.error("digest model call failed", e);
    }
  }
  return {
    overview: ai?.overview ?? null,
    decisions: ai?.decisions ?? [],
    threads: g.threads.map((t, i) => {
      const latest = JSON.parse(t.week[t.week.length - 1].body) as CheckpointBody;
      return {
        id: t.id,
        title: t.title,
        status: t.status,
        checkpoints: t.week.length,
        apps: [...new Set(t.week.map((c) => c.source))],
        progress: ai?.progress.get(i + 1) ?? t.summary_line ?? short(latest.state)
      };
    }),
    stalled: g.stalled
  };
}

/** Hourly cron: last week's digest for Pro accounts that saved checkpoints in it and have none yet,
 *  those that have gone longest without one first. */
export async function runDigests(env: Env, now = new Date()): Promise<void> {
  const week = digestWeek(now);
  // Sorted first (LIMIT -1 keeps SQLite from merging the two steps), so the search through checkpoints
  // stops once enough accounts are found.
  const { results } = await env.DB.prepare(
    `SELECT q.id AS user_id FROM (SELECT id, (SELECT MAX(week) FROM digests WHERE user_id = users.id) AS last FROM users
                                  WHERE ${PLAN_SQL} = 'pro' AND NOT EXISTS (SELECT 1 FROM digests WHERE user_id = users.id AND week = ?)
                                  ORDER BY last, id LIMIT -1) q
     WHERE EXISTS (SELECT 1 FROM checkpoints c WHERE c.user_id = q.id AND c.created_at >= ? AND c.created_at < ?)
     LIMIT ?`
  )
    .bind(week, iso(week), iso(week, 7), USERS_PER_RUN)
    .all<{ user_id: string }>();
  for (const { user_id } of results) {
    try {
      const body = await buildDigest(env, user_id, week);
      if (body) {
        await env.DB.prepare(`INSERT OR IGNORE INTO digests (user_id, week, body) VALUES (?, ?, ?)`).bind(user_id, week, JSON.stringify(body)).run();
      }
    } catch (e) {
      console.error("digest failed for a user", e);
    }
  }
}

/** The digest of `week`, or the newest one. */
export async function getDigest(db: D1Database, userId: string, week?: string): Promise<Digest | null> {
  const row = week
    ? await db.prepare(`SELECT * FROM digests WHERE user_id = ? AND week = ?`).bind(userId, week).first<{ week: string; body: string; created_at: string }>()
    : await db.prepare(`SELECT * FROM digests WHERE user_id = ? ORDER BY week DESC LIMIT 1`).bind(userId).first<{ week: string; body: string; created_at: string }>();
  return row ? { week: row.week, created_at: row.created_at, ...(JSON.parse(row.body) as DigestBody) } : null;
}

/** Every digest, newest first, for the JSON export. */
export async function exportDigests(db: D1Database, userId: string): Promise<Digest[]> {
  const { results } = await db.prepare(`SELECT * FROM digests WHERE user_id = ? ORDER BY week DESC`).bind(userId).all<{ week: string; body: string; created_at: string }>();
  return results.map((r) => ({ week: r.week, created_at: r.created_at, ...(JSON.parse(r.body) as DigestBody) }));
}

/** Weeks with a digest, newest first. */
export async function digestWeeks(db: D1Database, userId: string, limit = 8): Promise<string[]> {
  const { results } = await db.prepare(`SELECT week FROM digests WHERE user_id = ? ORDER BY week DESC LIMIT ?`).bind(userId, limit).all<{ week: string }>();
  return results.map((r) => r.week);
}
