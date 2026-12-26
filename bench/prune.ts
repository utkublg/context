// Run with npm run test:prune. The daily vector clean-up on an in-memory database, with a pretend Vectorize.
import assert from "node:assert/strict";
import { pruneVectors } from "../src/semantic";
import { createTestDb } from "./d1";

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
// name: [plan, pro_until, has Pro]
const ACCOUNTS: Record<string, [string, string | null, boolean]> = {
  free: ["free", null, false],
  pro: ["pro", null, true],
  invited: ["free", at(5), true],
  lapsed: ["free", at(-1), false],
  returned: ["pro", at(-40), true],
  big: ["free", null, false]
};

/** Every kind of account, each with every kind of row. `keep` and `drop` are the ids of vectors that must stay and go. */
async function setup() {
  const db = createTestDb();
  const keep = new Set<string>();
  const drop = new Set<string>();
  const insert = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run();
  for (const [user, [plan, until, pro]] of Object.entries(ACCOUNTS)) {
    await insert("INSERT INTO users(id,google_sub,email,plan,pro_until) VALUES(?1,?1,?1,?2,?3)", user, plan, until);
    await insert("INSERT INTO threads(id,user_id,title) VALUES(?1,?1,'T')", user);
    const n = user === "big" ? 700 : 3;
    for (const status of ["active", "superseded", "forgotten"])
      for (let i = 0; i < n * 2; i++) {
        const id = `m-${user}-${status}-${i}`;
        await insert("INSERT INTO memories(id,user_id,content,category,source,status,embedded_with) VALUES(?,?,'x','goals','a',?,?)", id, user, status, i % 2 ? "model" : null);
        if (i % 2) (pro && status === "active" ? keep : drop).add(id);
      }
    for (let i = 0; i < n * 2; i++) {
      const id = `c-${user}-${i}`;
      await insert("INSERT INTO checkpoints(id,thread_id,user_id,source,body,embedded_with) VALUES(?1,?2,?2,'a','{}',?3)", id, user, i % 2 ? "model" : null);
      if (i % 2) (pro ? keep : drop).add(id);
    }
  }
  for (let i = 0; i < 600; i++) {
    await insert("INSERT INTO vector_tombstones VALUES(?)", `gone-${i}`);
    drop.add(`gone-${i}`);
  }
  const stored = new Set([...keep, ...drop]);
  const calls = { n: 0, failAt: 0, before: async () => {} };
  const index = {
    deleteByIds: async (ids: string[]) => {
      calls.n++;
      await calls.before();
      if (calls.n === calls.failAt) throw new Error("Vectorize is down");
      for (const id of ids) stored.delete(id);
    }
  };
  const env = { DB: db, VECTORS: index, THREAD_VECTORS: index } as any;
  const marked = async () =>
    new Set((await db.prepare("SELECT id FROM memories WHERE embedded_with IS NOT NULL UNION ALL SELECT id FROM checkpoints WHERE embedded_with IS NOT NULL UNION ALL SELECT id FROM vector_tombstones").all<{ id: string }>()).results.map((r) => r.id));
  return { db, env, keep, stored, calls, marked };
}

// Exactly the vectors nothing needs any more go, and the database agrees with the index. Also
// before migration 0018 has run, and with query statistics (ANALYZE), which change SQLite's plans.
for (const change of ["", "DROP INDEX memories_embedded; DROP INDEX checkpoints_embedded", "ANALYZE"]) {
  const t = await setup();
  for (const sql of change.split(";").filter(Boolean)) await t.db.prepare(sql).run();
  await pruneVectors(t.env);
  assert.deepEqual(t.stored, t.keep);
  assert.deepEqual(await t.marked(), t.keep);
}

// Vectorize fails halfway: no vector is left that the database has lost track of, and the next run finishes.
for (const failAt of [1, 2, 3, 6]) {
  const t = await setup();
  t.calls.failAt = failAt;
  await assert.rejects(pruneVectors(t.env), /Vectorize is down/);
  const marked = await t.marked();
  for (const id of t.stored) assert.ok(marked.has(id));
  await pruneVectors(t.env);
  assert.deepEqual(t.stored, t.keep);
  assert.deepEqual(await t.marked(), t.keep);
}

// An account goes back to Pro during the run: what it has left stays, and its marks are right.
{
  const t = await setup();
  t.calls.before = async () => void (t.calls.n === 1 && (await t.db.prepare("UPDATE users SET plan = 'pro' WHERE id = 'big'").run()));
  await pruneVectors(t.env);
  assert.deepEqual(await t.marked(), t.stored);
  for (const id of t.keep) assert.ok(t.stored.has(id));
  assert.ok([...t.stored].some((id) => id.startsWith("m-big-active")));
  assert.ok(![...t.stored].some((id) => /superseded|forgotten|lapsed|free|gone/.test(id)));
}

// It must not go back to reading whole tables: rows are found through the indexes of migration 0018.
for (const analyze of [false, true]) {
  const t = await setup();
  if (analyze) await t.db.prepare("ANALYZE").run();
  const queries: string[] = [];
  const db = { prepare: (q: string) => (queries.push(q), { all: async () => ({ results: [] }) }) };
  await pruneVectors({ ...t.env, DB: db });
  for (const q of queries.slice(1)) {
    const plan = (await t.db.prepare(`EXPLAIN QUERY PLAN ${q}`).all<{ detail: string }>()).results.map((r) => r.detail).join("\n");
    assert.match(plan, /_embedded/);
    assert.doesNotMatch(plan, /SCAN (memories|checkpoints|users|t|u)\b/, plan);
  }
}
console.log("prune: all checks passed");
