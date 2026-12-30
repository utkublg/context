// Automatic cleanup (Pro). Once a week, a model on Workers AI reads the user's memories and
// suggests merging duplicates (or a contradiction into the newer fact) and forgetting things
// that are outdated. The user applies or dismisses each suggestion on /cleanup, or turns on
// automatic merging. Everything applied goes through the normal merge and forget, so Pro history
// can undo it.
import type { Env } from "./env";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  forgetMemory,
  guardedMerge,
  listActive,
  mergedMemory,
  mergeMemories,
  newId,
  NOW_SQL,
  PLAN_SQL,
  writeAllowance,
  type Memory
} from "./memories";

export const CLEANUP_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
/** Who the History page says made the change. */
export const CLEANUP_EDITOR = "Cleanup";
const CHUNK = 150;
const MAX_CHUNKS = 4;
const MAX_SUGGESTIONS = 30;
/** Accounts processed per hourly run. Each costs up to MAX_CHUNKS model calls. */
const USERS_PER_RUN = 3;
const EVERY_DAYS = 7;
/** "Check now" is allowed once this often. */
export const MANUAL_COOLDOWN_MINUTES = 60;

export interface Suggestion {
  id: string;
  /** merge and forget come from the weekly cleanup (Pro); conflict from the check after an import (everyone). */
  kind: "merge" | "forget" | "conflict";
  memory_ids: string[];
  content: string | null;
  reason: string;
  created_at: string;
}

/** A pending suggestion with the memories it's about (all still active). */
export interface SuggestionView extends Suggestion {
  memories: Memory[];
}

export const cleanupAvailable = (env: Pick<Env, "AI">) => !!env.AI;

const SCHEMA = {
  type: "object",
  properties: {
    suggestions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["merge", "forget"] },
          ids: { type: "array", items: { type: "string" } },
          content: { type: "string" },
          reason: { type: "string" }
        },
        required: ["kind", "ids", "reason"]
      }
    }
  },
  required: ["suggestions"]
};

function prompt(today: string): string {
  return `You tidy up a person's long-term memory, which their AI assistants share. Each line is one memory: [id] (category; "said" if the person stated it, "inferred" if an assistant guessed it; date learned) text.

Today is ${today}. Suggest only changes you are confident about. Most memories need no change; an empty list is a good answer.

- merge: two or more memories that say the same thing, or that contradict each other where the newer one replaces the older (for example "Lives in Lisbon" learned in August and "Lives in Porto" learned in October). Give every id and one sentence in the third person that keeps every detail worth keeping; for a contradiction, the sentence states the newer fact. Do not merge facts that are merely related.
- forget: a memory that is clearly no longer true or useful, such as a plan whose date has passed or a short-lived "current" item many months old. One id each. Never forget instructions.

Each reason is one short sentence the person will read, e.g. "Both say you're vegetarian." Use each id at most once. Return JSON only.`;
}

const line = (m: Memory) =>
  `[${m.id}] (${CATEGORY_LABELS[m.category]}; ${m.explicit ? "said" : "inferred"}; ${m.learned_on ?? m.created_at.slice(0, 10)}) ${m.content}`;

/** One model call that returns the array under `key` in its JSON answer. */
async function askModel(env: Env, system: string, lines: string[], schema: object, key: string): Promise<unknown[]> {
  const res = (await env.AI!.run(CLEANUP_MODEL as any, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: lines.join("\n") }
    ],
    response_format: { type: "json_schema", json_schema: schema },
    max_tokens: 2048,
    temperature: 0
  } as any)) as { response?: unknown };
  const out = typeof res.response === "string" ? JSON.parse(res.response) : res.response;
  const list = (out as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(list) ? list : [];
}

/** Keeps only suggestions that point at real, distinct memories, each memory used once. */
export function validate(raw: unknown[], memories: Memory[]): Omit<Suggestion, "id" | "created_at">[] {
  const byId = new Map(memories.map((m) => [m.id, m]));
  const used = new Set<string>();
  const out: Omit<Suggestion, "id" | "created_at">[] = [];
  for (const r of raw as { kind?: unknown; ids?: unknown; content?: unknown; reason?: unknown }[]) {
    if (out.length >= MAX_SUGGESTIONS) break;
    if (!r || !Array.isArray(r.ids) || typeof r.reason !== "string" || !r.reason.trim()) continue;
    const ids = [...new Set(r.ids.filter((i): i is string => typeof i === "string"))];
    if (ids.length === 0 || ids.some((i) => !byId.has(i) || used.has(i))) continue;
    const reason = r.reason.trim().slice(0, 200);
    if (r.kind === "merge") {
      const content = typeof r.content === "string" ? r.content.trim() : "";
      if (ids.length < 2 || content.length < 3 || content.length > 500) continue;
      out.push({ kind: "merge", memory_ids: ids, content, reason });
    } else if (r.kind === "forget") {
      if (ids.length !== 1 || byId.get(ids[0])!.category === "instructions") continue;
      out.push({ kind: "forget", memory_ids: ids, content: null, reason });
    } else continue;
    ids.forEach((i) => used.add(i));
  }
  return out;
}

/** Runs a cleanup pass for one account, replacing its pending suggestions. Returns how many it found. */
export async function cleanupUser(env: Env, userId: string): Promise<number> {
  const db = env.DB;
  await db.prepare(`UPDATE users SET cleanup_at = ${NOW_SQL} WHERE id = ?`).bind(userId).run();
  const memories = await listActive(db, userId);
  if (memories.length < 2 || !env.AI) return 0;
  // Dismissed suggestions aren't offered again for the same memories.
  const { results: dismissed } = await db
    .prepare(`SELECT memory_ids FROM cleanup_suggestions WHERE user_id = ? AND status = 'dismissed' AND kind != 'conflict'`)
    .bind(userId)
    .all<{ memory_ids: string }>();
  const seen = new Set(dismissed.map((d) => JSON.parse(d.memory_ids).sort().join(",")));

  const found: Omit<Suggestion, "id" | "created_at">[] = [];
  let answered = 0;
  // listActive groups by category, so related memories mostly land in the same chunk.
  for (let i = 0; i < memories.length && i / CHUNK < MAX_CHUNKS; i += CHUNK) {
    const chunk = memories.slice(i, i + CHUNK);
    try {
      const raw = await askModel(env, prompt(new Date().toISOString().slice(0, 10)), chunk.map(line), SCHEMA, "suggestions");
      found.push(...validate(raw, chunk));
      answered++;
    } catch (e) {
      console.error("cleanup model call failed", e);
    }
  }
  // If the model never answered, keep whatever was already waiting for review.
  if (answered === 0) return 0;
  const fresh = found.filter((s) => !seen.has([...s.memory_ids].sort().join(","))).slice(0, MAX_SUGGESTIONS);
  const ts = new Date().toISOString();
  await db.batch([
    db.prepare(`DELETE FROM cleanup_suggestions WHERE user_id = ? AND status = 'pending' AND kind != 'conflict'`).bind(userId),
    ...fresh.map((s) =>
      db
        .prepare(`INSERT INTO cleanup_suggestions (id, user_id, kind, memory_ids, content, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(newId(), userId, s.kind, JSON.stringify(s.memory_ids), s.content, s.reason, ts)
    )
  ]);
  const auto = await db.prepare(`SELECT cleanup_auto FROM users WHERE id = ?`).bind(userId).first<{ cleanup_auto: number }>();
  if (auto?.cleanup_auto) await applyMerges(db, userId);
  return fresh.length;
}

/** Hourly cron: Pro accounts whose last pass is a week old (or never ran), a few at a time. */
export async function runCleanups(env: Env): Promise<void> {
  if (!env.AI) return;
  const { results } = await env.DB.prepare(
    `SELECT id FROM users WHERE ${PLAN_SQL} = 'pro'
       AND (cleanup_at IS NULL OR cleanup_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${EVERY_DAYS} days'))
       AND (SELECT COUNT(*) FROM memories m WHERE m.user_id = users.id AND m.status = 'active') >= 2
     ORDER BY cleanup_at IS NOT NULL, cleanup_at LIMIT ?`
  )
    .bind(USERS_PER_RUN)
    .all<{ id: string }>();
  for (const { id } of results) {
    try {
      await cleanupUser(env, id);
    } catch (e) {
      console.error("cleanup failed for an account", e);
    }
  }
}

/** Pending suggestions: the weekly cleanup's ("cleanup"), the import check's ("conflicts"), or both. */
export async function pendingSuggestions(
  db: D1Database,
  userId: string,
  which: "cleanup" | "conflicts" | "all" = "cleanup"
): Promise<SuggestionView[]> {
  const kinds = which === "all" ? "" : which === "conflicts" ? "AND kind = 'conflict'" : "AND kind != 'conflict'";
  const pending = `FROM cleanup_suggestions WHERE user_id = ?1 AND status = 'pending' ${kinds}`;
  const [{ results }, { results: memories }] = await Promise.all([
    db
      .prepare(`SELECT id, kind, memory_ids, content, reason, created_at ${pending} ORDER BY kind, created_at`)
      .bind(userId)
      .all<Omit<Suggestion, "memory_ids"> & { memory_ids: string }>(),
    // Only the memories they name, as every signed-in home page asks. The plus signs make SQLite
    // look those up by id instead of going through all of the account's memories.
    db
      .prepare(
        `SELECT * FROM memories WHERE +user_id = ?1 AND +status = 'active'
         AND id IN (SELECT j.value FROM (SELECT memory_ids ${pending}) s, json_each(s.memory_ids) j)`
      )
      .bind(userId)
      .all<Memory>()
  ]);
  const byId = new Map(memories.map((m) => [m.id, m]));
  // A memory that changed since the pass makes its suggestion out of date; it's just not shown.
  return results
    .map((r) => ({ ...r, memory_ids: JSON.parse(r.memory_ids) as string[] }))
    .filter((r) => r.memory_ids.every((id) => byId.has(id)))
    .map((r) => ({ ...r, memories: r.memory_ids.map((id) => byId.get(id)!) }));
}

export async function countPending(db: D1Database, userId: string): Promise<number> {
  return (await pendingSuggestions(db, userId)).length;
}

/** Applies one pending suggestion. False if it no longer applies (the memories changed). */
export async function applySuggestion(db: D1Database, userId: string, id: string): Promise<boolean> {
  const s = await db
    .prepare(`SELECT kind, memory_ids, content FROM cleanup_suggestions WHERE id = ? AND user_id = ? AND status = 'pending' AND kind != 'conflict'`)
    .bind(id, userId)
    .first<{ kind: Suggestion["kind"]; memory_ids: string; content: string | null }>();
  if (!s) return false;
  const ids = JSON.parse(s.memory_ids) as string[];
  let ok = false;
  if (s.kind === "merge" && s.content) {
    if ((await writeAllowance(db, userId, { addsActive: false })).left < 1) return false;
    ok = !!(await mergeMemories(db, userId, ids, { content: s.content }, CLEANUP_EDITOR));
  } else if (s.kind === "forget") {
    ok = await forgetMemory(db, userId, ids[0]);
  }
  await resolve(db, userId, id, ok ? "applied" : "dismissed");
  return ok;
}

/**
 * Applies every pending merge and returns how many it combined. All of them go to the database in one
 * batch, where each only happens if its memories are still as they were read. Whatever the batch leaves
 * is settled one by one: a merge whose memories changed, one over the account's limit, or all of them
 * if the batch failed (it's one transaction, so then it changed nothing) or the account isn't on Pro.
 */
export async function applyMerges(db: D1Database, userId: string): Promise<number> {
  const [pending, { left, plan }] = await Promise.all([pendingSuggestions(db, userId), writeAllowance(db, userId, { addsActive: false })]);
  const merges = pending.filter((s) => s.kind === "merge");
  const together = plan === "pro" ? merges.filter((s) => s.content).slice(0, left) : [];
  const done = new Set<string>();
  let failed: unknown;
  if (together.length) {
    const start = Date.now();
    const stmts = together.flatMap((s, i) => {
      // A millisecond apart, so History and the memory list keep them in order.
      const ts = new Date(start + i).toISOString();
      const memory = mergedMemory(userId, s.memories, { content: s.content! }, CLEANUP_EDITOR, true, ts);
      const applied = db
        .prepare(
          `UPDATE cleanup_suggestions SET status = 'applied', resolved_at = ${NOW_SQL}
           WHERE id = ? AND user_id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM memories WHERE id = ?)`
        )
        .bind(s.id, userId, memory.id);
      return [...guardedMerge(db, memory, s.memories, s.id), applied];
    });
    try {
      const results = await db.batch(stmts);
      together.forEach((s, i) => results[i * 3 + 2].meta.changes > 0 && done.add(s.id));
    } catch (e) {
      console.error("combining all repeats at once failed; trying them one by one", e);
      failed = e;
    }
  }
  for (const s of merges) if (!done.has(s.id) && (await applySuggestion(db, userId, s.id))) done.add(s.id);
  // Nothing left to do after a failure: the batch may have been saved and only its answer lost, so don't say "0".
  if (failed && !done.size) throw failed;
  return done.size;
}

export async function dismissSuggestion(db: D1Database, userId: string, id: string): Promise<void> {
  await resolve(db, userId, id, "dismissed");
}

async function resolve(db: D1Database, userId: string, id: string, status: "applied" | "dismissed") {
  await db
    .prepare(`UPDATE cleanup_suggestions SET status = ?, resolved_at = ${NOW_SQL} WHERE id = ? AND user_id = ? AND status = 'pending'`)
    .bind(status, id, userId)
    .run();
}

export async function cleanupSettings(db: D1Database, userId: string): Promise<{ auto: boolean; lastRun: string | null }> {
  const row = await db.prepare(`SELECT cleanup_auto, cleanup_at FROM users WHERE id = ?`).bind(userId).first<{ cleanup_auto: number; cleanup_at: string | null }>();
  return { auto: !!row?.cleanup_auto, lastRun: row?.cleanup_at ?? null };
}

export async function setCleanupAuto(db: D1Database, userId: string, auto: boolean): Promise<void> {
  await db.prepare(`UPDATE users SET cleanup_auto = ? WHERE id = ?`).bind(auto ? 1 : 0, userId).run();
}

// --- Conflicts after an import (every plan) --------------------------------------------
// People favour different AI apps for different things, so each app's memory is up to date on
// different topics. Right after an import into an account that already had memories, one pass
// compares the new memories with the old ones and lists pairs that can't both be true. The user
// keeps one of each pair (the other is forgotten) or keeps both.

/** Lines per model call, model calls per import, and conflicts kept per import. */
const CONFLICT_CHUNK = 140;
const NEW_PER_BLOCK = 40;
const MAX_CONFLICT_CALLS = 6;
const MAX_CONFLICTS = 20;

const CONFLICT_SCHEMA = {
  type: "object",
  properties: {
    conflicts: {
      type: "array",
      items: {
        type: "object",
        properties: { ids: { type: "array", items: { type: "string" } }, reason: { type: "string" } },
        required: ["ids", "reason"]
      }
    }
  },
  required: ["conflicts"]
};

const CONFLICT_PROMPT = `You find contradictions in a person's long-term memory, which their AI assistants share. They just imported memories from one AI assistant into memory that already held facts from others, and each assistant may be up to date on different things.

Each line is one memory: [id] NEW or OLD (category; date learned) text. NEW lines were just imported. OLD lines were already there.

For each NEW memory, check whether an OLD memory says something that cannot also be true now. Report it when they give different answers about the same thing: where the person lives, their job, a project's status or plans, who someone is to them, or a preference that points the other way (long answers vs short answers).

Do not report: the same fact in other words, one memory adding detail to the other ("Is vegetarian" and "Is vegetarian and avoids dairy"), facts that are related but can both be true, or one more item in something that can hold many (a second sibling, friend, project or hobby is not a contradiction).

Answer in this shape, copying ids exactly as they appear inside the brackets, with at least one NEW and one OLD id per conflict (at most three ids):
{"conflicts":[{"ids":["<OLD id>","<NEW id>"],"reason":"These disagree about where you live."}]}
Each reason is one short sentence the person will read that names what the memories disagree about. Use each id at most once. If nothing contradicts, answer {"conflicts":[]}.`;

const conflictLine = (fresh: Set<string>) => (m: Memory) => {
  const isNew = fresh.has(m.id);
  // An imported memory's created_at is the import itself, so only its own date tells when it was true.
  const learned = m.learned_on ?? (isNew ? "unknown" : m.created_at.slice(0, 10));
  return `[${m.id}] ${isNew ? "NEW" : "OLD"} (${CATEGORY_LABELS[m.category]}; ${learned}) ${m.content}`;
};

/** Groups old and new memories of the same category, then packs the groups into model calls. */
export function conflictBatches(existing: Memory[], fresh: Memory[]): Memory[][] {
  const blocks: Memory[][] = [];
  for (const cat of CATEGORIES) {
    const n = fresh.filter((m) => m.category === cat);
    const e = existing.filter((m) => m.category === cat);
    if (!n.length || !e.length) continue;
    if (n.length + e.length <= CONFLICT_CHUNK) {
      blocks.push([...e, ...n]);
      continue;
    }
    const oldPer = CONFLICT_CHUNK - NEW_PER_BLOCK;
    for (let i = 0; i < n.length; i += NEW_PER_BLOCK) {
      for (let j = 0; j < e.length; j += oldPer) blocks.push([...e.slice(j, j + oldPer), ...n.slice(i, i + NEW_PER_BLOCK)]);
    }
  }
  // Small categories share a call, which also lets the model catch the odd clash across categories.
  const batches: Memory[][] = [];
  for (const b of blocks) {
    const fit = batches.find((x) => x.length + b.length <= CONFLICT_CHUNK);
    if (fit) fit.push(...b);
    else batches.push([...b]);
  }
  return batches;
}

/** Keeps conflicts between real memories, with at least one new and one old, each memory used once. */
export function validateConflicts(raw: unknown[], batch: Memory[], fresh: Set<string>, used: Set<string>) {
  const known = new Set(batch.map((m) => m.id));
  const out: Omit<Suggestion, "id" | "created_at">[] = [];
  for (const r of raw as { ids?: unknown; reason?: unknown }[]) {
    if (!r || !Array.isArray(r.ids) || typeof r.reason !== "string" || !r.reason.trim()) continue;
    const ids = [...new Set(r.ids.filter((i): i is string => typeof i === "string"))];
    if (ids.length < 2 || ids.length > 3 || ids.some((i) => !known.has(i) || used.has(i))) continue;
    if (!ids.some((i) => fresh.has(i)) || ids.every((i) => fresh.has(i))) continue;
    out.push({ kind: "conflict", memory_ids: ids, content: null, reason: r.reason.trim().slice(0, 200) });
    ids.forEach((i) => used.add(i));
  }
  return out;
}

/** Compares just-imported memories with the ones the account already had, and saves the conflicts it finds.
 *  False if the model never answered. */
export async function findImportConflicts(env: Env, userId: string, existing: Memory[], imported: Memory[]): Promise<boolean> {
  if (!env.AI) return false;
  const fresh = new Set(imported.map((m) => m.id));
  const batches = conflictBatches(existing, imported);
  if (batches.length > MAX_CONFLICT_CALLS) console.log(`import conflicts: checking ${MAX_CONFLICT_CALLS} of ${batches.length} batches`);
  const checked = batches.slice(0, MAX_CONFLICT_CALLS);
  // In parallel, so the person waits for one model call rather than six.
  const answers = await Promise.allSettled(
    checked.map((b) => askModel(env, CONFLICT_PROMPT, b.map(conflictLine(fresh)), CONFLICT_SCHEMA, "conflicts"))
  );
  const used = new Set<string>();
  const found: Omit<Suggestion, "id" | "created_at">[] = [];
  answers.forEach((a, i) => {
    if (a.status === "fulfilled") found.push(...validateConflicts(a.value, checked[i], fresh, used));
    else console.error("import conflict check failed", a.reason);
  });
  const answered = !batches.length || answers.some((a) => a.status === "fulfilled");
  const keep = await stillTrue(env.DB, userId, found.slice(0, MAX_CONFLICTS), [...existing, ...imported]);
  if (!keep.length) return answered;
  const ts = new Date().toISOString();
  // A browser resends the request by itself if the connection drops, so the same check can run twice at once:
  // an imported memory that already is in a conflict isn't added again.
  await env.DB.batch(
    keep.map((s) =>
      env.DB
        .prepare(
          `INSERT INTO cleanup_suggestions (id, user_id, kind, memory_ids, content, reason, created_at)
           SELECT ?1, ?2, 'conflict', ?3, NULL, ?4, ?5
           WHERE NOT EXISTS (SELECT 1 FROM cleanup_suggestions WHERE user_id = ?2 AND kind = 'conflict' AND instr(memory_ids, ?6))`
        )
        .bind(newId(), userId, JSON.stringify(s.memory_ids), s.reason, ts, s.memory_ids.find((id) => fresh.has(id))!)
    )
  );
  return answered;
}

/** The person can edit or delete memories while the model answers: drops conflicts whose memories no longer say what it read. */
async function stillTrue<T extends { memory_ids: string[] }>(db: D1Database, userId: string, found: T[], read: Memory[]): Promise<T[]> {
  if (!found.length) return [];
  const ids = found.flatMap((s) => s.memory_ids);
  const { results } = await db
    .prepare(`SELECT id, content FROM memories WHERE user_id = ? AND status = 'active' AND id IN (${ids.map(() => "?").join(", ")})`)
    .bind(userId, ...ids)
    .all<{ id: string; content: string }>();
  const text = new Map(read.map((m) => [m.id, m.content]));
  const same = new Set(results.filter((m) => m.content === text.get(m.id)).map((m) => m.id));
  return found.filter((s) => s.memory_ids.every((id) => same.has(id)));
}

/** The user picked the memory that's right: the others in the conflict are forgotten. False if it no longer applies. */
export async function keepFromConflict(db: D1Database, userId: string, id: string, keepId: string): Promise<boolean> {
  const s = await db
    .prepare(`SELECT memory_ids FROM cleanup_suggestions WHERE id = ? AND user_id = ? AND status = 'pending' AND kind = 'conflict'`)
    .bind(id, userId)
    .first<{ memory_ids: string }>();
  if (!s) return false;
  const ids = JSON.parse(s.memory_ids) as string[];
  if (!ids.includes(keepId)) return false;
  for (const other of ids) if (other !== keepId) await forgetMemory(db, userId, other);
  await resolve(db, userId, id, "applied");
  return true;
}
