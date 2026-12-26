// Run with npm run test:cleanup. Combining repeats, with an in-memory database.
import assert from "node:assert/strict";
import app from "../src/web";
import { applyMerges, applySuggestion, cleanupUser, dismissSuggestion } from "../src/cleanup";
import { confirmMemory, forgetMemory, mergeMemories, updateMemory, type Memory } from "../src/memories";
import { createSessionCookie } from "../src/session";
import { createTestDb } from "./d1";

const db = createTestDb();
/** The same database, calling `before` ahead of every trip to it. */
function watched(before: (trip: number, batch: boolean) => Promise<void> | void) {
  let trips = 0;
  const trip = (batch: boolean, run: () => Promise<any>) => async () => (await before(++trips, batch), run());
  const wrap = (s: any): any => ({ raw: s, bind: (...a: unknown[]) => wrap(s.bind(...a)), all: trip(false, () => s.all()), first: trip(false, () => s.first()), run: trip(false, () => s.run()) });
  const batch = (all: any[]) => trip(true, () => db.batch(all.map((s) => s.raw)))();
  return { db: { prepare: (q: string) => wrap(db.prepare(q)), batch } as unknown as D1Database, trips: () => trips };
}

let users = 0;
/** An account with a pending merge for each list of memories, e.g. ["A B", "C D"]. */
async function account(merges: string[], plan = "pro") {
  const user = `user${users++}`;
  await db.prepare("INSERT INTO users(id,google_sub,email,plan) VALUES(?,?,?,?)").bind(user, user, user, plan).run();
  for (const name of new Set(merges.join(" ").split(" "))) {
    await db.prepare("INSERT INTO memories(id,user_id,content,category,source,confidence,created_at,updated_at) VALUES(?,?,?,'projects','Claude',0.6,'2026-01-01','2026-01-01')").bind(user + name, user, name).run();
  }
  for (const [i, m] of merges.entries()) {
    await db.prepare("INSERT INTO cleanup_suggestions(id,user_id,kind,memory_ids,content,reason,created_at) VALUES(?,?,'merge',?,?,'Same.','2026-01-01')").bind(`${user}s${i}`, user, JSON.stringify(m.split(" ").map((n) => user + n)), `merged ${m}`).run();
  }
  const rows = async () => (await db.prepare("SELECT * FROM memories WHERE user_id = ? ORDER BY rowid").bind(user).all<Memory>()).results;
  const active = async () => (await rows()).filter((m) => m.status === "active").map((m) => m.content).sort();
  const statuses = async () => (await db.prepare("SELECT status FROM cleanup_suggestions WHERE user_id = ? ORDER BY id").bind(user).all<{ status: string }>()).results.map((s) => s.status);
  return { user, rows, active, statuses };
}

// Every repeat is combined in a few trips, however many there are; the originals stay in history, linked to the new memory.
const many = Array.from({ length: 30 }, (_, i) => `X${i} Y${i}`);
let a = await account(many);
const w = watched(() => {});
assert.equal(await applyMerges(w.db, a.user), 30);
assert.equal(w.trips(), 4);
const rows = await a.rows();
assert.equal(rows.length, 90);
for (const m of rows.filter((r) => r.status === "active")) {
  const olds = rows.filter((r) => r.superseded_by === m.id);
  assert.deepEqual(olds.map((o) => [o.status, o.updated_at]), [["superseded", m.updated_at], ["superseded", m.updated_at]]);
  assert.equal(m.content, `merged ${olds.map((o) => o.content).join(" ")}`);
  assert.deepEqual([m.supersedes_id, m.edited_by, m.source, m.confidence], [olds[0].id, "Cleanup", "Claude", 0.6]);
}
assert.equal(new Set(rows.filter((r) => r.status === "active").map((r) => r.updated_at)).size, 30);
assert.deepEqual(new Set(await a.statuses()), new Set(["applied"]));
assert.equal(await applyMerges(db, a.user), 0);

// Suggestions that share a memory: the first one wins, as if they were applied one after the other.
a = await account(["A B", "B C", "C D"]);
assert.equal(await applyMerges(db, a.user), 2);
assert.deepEqual([await a.active(), await a.statuses()], [["merged A B", "merged C D"], ["applied", "dismissed", "applied"]]);

// More memories in one merge than D1 allows parameters in a statement.
a = await account([Array.from({ length: 120 }, (_, i) => `Z${i}`).join(" "), "A B"]);
const limited = watched(() => {});
assert.equal(await applyMerges(limited.db, a.user), 2);
assert.equal(limited.trips(), 4);

// Near the account limit, what doesn't fit stays pending.
a = await account(["A B", "C D", "E F"]);
await db.prepare(`INSERT INTO memories(id,user_id,content,category,source,status) WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 29993)
  SELECT ?1 || i, ?1, 'old', 'current', 'x', 'forgotten' FROM c`).bind(a.user).run();
assert.equal(await applyMerges(db, a.user), 1);
assert.deepEqual([await a.active(), await a.statuses()], [["C", "D", "E", "F", "merged A B"], ["applied", "pending", "pending"]]);

// A Pro account that lapsed keeps no history: its originals are deleted.
a = await account(["A B", "B C"], "free");
assert.equal(await applyMerges(db, a.user), 1);
assert.deepEqual([(await a.rows()).map((m) => m.content), await a.statuses()], [["C", "merged A B"], ["applied", "dismissed"]]);

// If the batch fails nothing of it is saved, and the merges are applied one by one.
const log = console.error;
console.error = () => {};
a = await account(["A B", "C D"]);
let fail = true;
assert.equal(await applyMerges(watched((_, batch) => { if (batch && fail) { fail = false; throw new Error("stub failure"); } }).db, a.user), 2);
assert.deepEqual([await a.active(), await a.statuses()], [["merged A B", "merged C D"], ["applied", "applied"]]);
console.error = log;

// Whatever else happens at any moment during the click, no fact is lost, doubled or brought back.
type Act = (user: string) => Promise<unknown>;
const during: Record<string, [Act, string[]]> = {
  edit: [(u) => updateMemory(db, u, u + "B", { content: "edited" }, "You"), ["A", "edited"]],
  forget: [(u) => forgetMemory(db, u, u + "B"), ["A"]],
  confirm: [(u) => confirmMemory(db, u, u + "B"), ["merged A B"]],
  dismiss: [(u) => dismissSuggestion(db, u, u + "s0"), ["A", "B"]],
  "second click": [(u) => applyMerges(db, u), ["merged A B"]],
  "click on one": [(u) => applySuggestion(db, u, u + "s0"), ["merged A B"]],
  "merge by an assistant": [(u) => mergeMemories(db, u, [u + "A", u + "B"], { content: "assistant" }, "Claude"), ["assistant"]]
};
for (const [name, [act, instead]] of Object.entries(during)) {
  for (let at = 1; at <= 4; at++) {
    a = await account(["A B", "C D"]);
    await applyMerges(watched(async (trip) => void (trip === at && (await act(a.user)))).db, a.user);
    const [active, [status]] = [await a.active(), await a.statuses()];
    const merged = active.includes("merged A B");
    assert.deepEqual(active, [...(merged ? ["merged A B"] : instead), "merged C D"].sort(), `${name} before trip ${at}`);
    assert.equal(status === "applied", merged, `${name} before trip ${at}`);
    if (name === "confirm") assert.equal((await a.rows()).find((m) => m.content === "merged A B")!.explicit, 1);
  }
}
// One merge by an assistant, on both plans, when something happens between its look at the memories and its write.
const [edit, forget, again] = [during.edit[0], during.forget[0], during["merge by an assistant"][0]];
for (const [plan, act, left] of [["pro", edit, ["A", "edited"]], ["free", edit, ["A", "edited"]], ["pro", forget, ["A"]], ["free", forget, ["A"]], ["pro", again, ["assistant"]], ["free", again, ["assistant"]]] as const) {
  a = await account(["A B"], plan);
  const slow = watched(async (_, batch) => void (batch && (await act(a.user))));
  assert.equal(await mergeMemories(slow.db, a.user, [a.user + "A", a.user + "B"], { content: "late" }, "Claude"), null);
  assert.deepEqual(await a.active(), [...left]);
}

// The button on the page, and the weekly pass with automatic cleanup on.
const env = { DB: db, PUBLIC_URL: "https://example.test", SESSION_SECRET: "local-test", AI: {} } as any;
a = await account(["A B", "C D"]);
const cookie = (await createSessionCookie(env.SESSION_SECRET, a.user, 0)).split(";")[0];
const res = await app.request(env.PUBLIC_URL + "/cleanup/apply-all", { method: "POST", headers: { Cookie: cookie } }, env);
assert.ok((await res.text()).includes("Combined 2 repeats. Undo any of them from History."));
a = await account(["A B"]);
await db.prepare("UPDATE users SET cleanup_auto = 1 WHERE id = ?").bind(a.user).run();
const AI = { run: async () => ({ response: { suggestions: [{ kind: "merge", ids: [a.user + "A", a.user + "B"], content: "Both.", reason: "Same." }] } }) };
assert.equal(await cleanupUser({ ...env, AI }, a.user), 1);
assert.deepEqual(await a.active(), ["Both."]);
console.log("Cleanup checks passed.");
