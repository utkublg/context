// AI summaries of work threads (Pro). Once a thread has some history, a model on Workers AI
// reads its checkpoints and writes a short "story so far" and a one-line status. resume shows the
// story above where the work stands, and /work shows both. The checkpoints themselves are never
// changed: the summary is extra, so a bad one can't lose anything.
import type { Env } from "./env";
import { CLEANUP_MODEL } from "./cleanup";
import { NOW_SQL, PLAN_SQL } from "./memories";
import { carriedCheckpoint, getCheckpoints, scrubSecrets, type Checkpoint, type CheckpointBody, type Thread } from "./threads";

export const SUMMARY_MODEL = CLEANUP_MODEL;
/** Threads summarised per hourly run. Each is one model call. */
const THREADS_PER_RUN = 10;
/** A thread needs this much history before a summary says more than its latest checkpoint. */
const MIN_CHECKPOINTS = 3;
/** Wait until a thread has been quiet this long, so a burst of checkpoints is summarised once. */
const SETTLE_MINUTES = 30;
/** Re-summarise after this many new checkpoints, or after this long if there are any. */
const RESUMMARISE_AFTER = 3;
const RESUMMARISE_HOURS = 24;
/** How much of the thread the model reads; the newest checkpoints win when it's long. */
const INPUT_CHARS = 30_000;

const SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    one_line: { type: "string" }
  },
  required: ["summary", "one_line"]
};

const PROMPT = `You summarise one piece of a person's ongoing work for them and for the AI assistants that will continue it. The input is the work's checkpoints, oldest first. Each was saved by an AI app the person used (ChatGPT, Claude, Codex, ...) and says where the work stood then: state, decisions, open questions, next steps, exact text and links. A block marked "Folded from earlier checkpoints" holds what older checkpoints left behind.

Write:
- summary: 3 to 6 sentences of plain prose. What the work is for, how it got here (the turns and decisions that mattered, and why), and where it stands now. Mention which apps were used only if it helps.
- one_line: under 15 words: where the work stands now, e.g. "Parser done; testing with a real Grok export next."

Use only what the checkpoints say. Never invent details, names, numbers or outcomes. Leave out passwords, keys and tokens. Write in the language the checkpoints are written in. Return JSON only.`;

function renderBody(b: CheckpointBody): string {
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

/** The thread as the model reads it: carried record first, then checkpoints oldest first, newest kept when over budget. */
export function threadInput(t: Thread, newestFirst: Checkpoint[]): string {
  const head = `Work: ${t.title}\nStatus: ${t.status}`;
  let budget = INPUT_CHARS - head.length;
  const carried = t.carried
    ? `--- Folded from earlier checkpoints ---\n${renderBody(carriedCheckpoint(t.id, t.carried, t.carried_until ?? "").body)}`.slice(0, 10_000)
    : "";
  budget -= carried.length;
  const blocks: string[] = [];
  for (const c of newestFirst) {
    const block = `--- ${c.created_at.slice(0, 16).replace("T", " ")} UTC, saved by ${c.source} ---\n${renderBody(c.body)}`;
    if (block.length > budget) break;
    blocks.unshift(block);
    budget -= block.length;
  }
  return [head, carried, ...blocks].filter(Boolean).join("\n\n");
}

/** Checks the model's answer; null if it isn't usable. */
export function validSummary(raw: unknown): { summary: string; one_line: string } | null {
  const r = raw as { summary?: unknown; one_line?: unknown } | null;
  if (!r || typeof r.summary !== "string" || typeof r.one_line !== "string") return null;
  const summary = scrubSecrets(r.summary.trim());
  const one_line = scrubSecrets(r.one_line.trim().replace(/\s+/g, " "));
  if (summary.length < 20 || summary.length > 2_000 || one_line.length < 3 || one_line.length > 200) return null;
  return { summary, one_line };
}

async function askModel(env: Env, input: string): Promise<unknown> {
  const res = (await env.AI!.run(SUMMARY_MODEL as any, {
    messages: [
      { role: "system", content: PROMPT },
      { role: "user", content: input }
    ],
    response_format: { type: "json_schema", json_schema: SCHEMA },
    max_tokens: 700,
    temperature: 0.2
  } as any)) as { response?: unknown };
  return typeof res.response === "string" ? JSON.parse(res.response) : res.response;
}

/** Summarises one thread and saves the result. False if the model gave nothing usable. */
export async function summariseThread(env: Env, t: Thread): Promise<boolean> {
  const checkpoints = await getCheckpoints(env.DB, t.user_id, t.id, 200);
  if (checkpoints.length === 0 || !env.AI) return false;
  const until = checkpoints[0].created_at;
  let result: ReturnType<typeof validSummary> = null;
  try {
    result = validSummary(await askModel(env, threadInput(t, checkpoints)));
  } catch (e) {
    console.error("summary model call failed", e);
  }
  // Recorded either way, so a thread the model can't summarise isn't retried every hour; the
  // next checkpoint makes it eligible again.
  await env.DB.prepare(
    `UPDATE threads SET summary = COALESCE(?, summary), summary_line = COALESCE(?, summary_line), summary_at = ${NOW_SQL}, summary_until = ? WHERE id = ?`
  )
    .bind(result?.summary ?? null, result?.one_line ?? null, until, t.id)
    .run();
  return !!result;
}

/** Hourly cron: Pro threads that have settled and changed enough since their last summary. */
export async function runSummaries(env: Env): Promise<void> {
  if (!env.AI) return;
  const { results } = await env.DB.prepare(
    `SELECT t.* FROM threads t
     WHERE (SELECT ${PLAN_SQL} FROM users WHERE users.id = t.user_id) = 'pro'
       AND t.updated_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${SETTLE_MINUTES} minutes')
       AND (t.summary_until IS NULL OR t.updated_at > t.summary_until)
       AND (t.carried IS NOT NULL OR (SELECT COUNT(*) FROM checkpoints c WHERE c.thread_id = t.id) >= ${MIN_CHECKPOINTS})
       AND (t.summary_until IS NULL
            OR (SELECT COUNT(*) FROM checkpoints c WHERE c.thread_id = t.id AND c.created_at > t.summary_until) >= ${RESUMMARISE_AFTER}
            OR t.summary_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${RESUMMARISE_HOURS} hours'))
     ORDER BY t.updated_at DESC LIMIT ?`
  )
    .bind(THREADS_PER_RUN)
    .all<Thread>();
  for (const t of results) {
    try {
      await summariseThread(env, t);
    } catch (e) {
      console.error("summary failed for a thread", e);
    }
  }
}
