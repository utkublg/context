// Run with npm run test:digests. The hourly digest job on an in-memory database with a faked model.
import assert from "node:assert/strict";
import { digestWeek, runDigests } from "../src/digest";
import { createTestDb } from "./d1";

console.error = () => {}; // failures are expected here
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((f: () => void, ms = 0) => realTimeout(f, ms / 1000)) as any;

const DAY = 86_400_000;
const id = (i: number) => `u${String(i).padStart(4, "0")}`;
const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => id(from + i));
const START = Date.parse("2026-12-14T00:57:00Z");
const week = (n: number) => new Date(START + n * 7 * DAY);

/** n Pro accounts that saved a checkpoint in each of the weeks the runs below write about. */
async function setup(n: number, weeks = 1) {
  const db = createTestDb();
  for (const u of ids(0, n)) {
    await db.prepare("INSERT INTO users(id,google_sub,email,plan) VALUES(?1,?1,?1,'pro')").bind(u).run();
    await db.prepare("INSERT INTO threads(id,user_id,title,created_at,updated_at) VALUES('t'||?1,?1,'T','2026-12-01','2026-12-01')").bind(u).run();
    for (let w = 0; w < weeks; w++)
      await db.prepare(`INSERT INTO checkpoints(id,thread_id,user_id,source,body,created_at) VALUES('c${w}'||?1,'t'||?1,?1,'Claude','{"state":"Going"}',?2)`).bind(u, `${digestWeek(week(w))}T10:00:00.000Z`).run();
  }
  const calls = { n: 0 };
  const answer = { response: { overview: "A week of steady work on one thing.", threads: [], decisions: [] } };
  const env = { DB: db, AI: { run: async () => (calls.n++, answer) } } as any;
  const got = async (w: number) => (await db.prepare("SELECT user_id, body FROM digests WHERE week = ? ORDER BY user_id").bind(digestWeek(week(w))).all<{ user_id: string; body: string }>()).results;
  return { db, env, calls, got, who: async (w: number) => (await got(w)).map((d) => d.user_id) };
}

// More accounts than the runs cover: everyone gets one before anyone gets a second.
{
  const t = await setup(30, 3);
  for (let w = 0; w < 3; w++) {
    await runDigests(t.env, week(w));
    assert.deepEqual(await t.who(w), ids(w * 10, w * 10 + 10));
  }
}
// Within a week, runs carry on where the last one stopped. Free accounts and idle ones are left out.
{
  const t = await setup(25);
  await t.db.prepare("UPDATE users SET plan = 'free' WHERE id = ?").bind(id(3)).run();
  await t.db.prepare("DELETE FROM checkpoints WHERE user_id = ?").bind(id(4)).run();
  for (let i = 0; i < 4; i++) await runDigests(t.env, week(0));
  assert.deepEqual(await t.who(0), ids(0, 25).filter((u) => u !== id(3) && u !== id(4)));
  assert.equal(t.calls.n, 23);
}
// Overlapping runs never give anyone two digests.
{
  const t = await setup(8);
  await Promise.all([runDigests(t.env, week(0)), runDigests(t.env, week(0))]);
  assert.deepEqual(await t.who(0), ids(0, 8));
}
// A run cut off during a model call leaves nothing half done: the next run writes that digest in full.
{
  const t = await setup(5);
  const run = t.env.AI.run;
  let stop = false;
  t.env.AI.run = () => (t.calls.n === 2 ? ((stop = true), new Promise(() => {})) : run());
  const db = t.env.DB;
  const dead = { ...t.env, DB: { prepare: (q: string) => (stop ? { bind: () => new Proxy({}, { get: () => () => new Promise(() => {}) }) } : db.prepare(q)) } };
  void runDigests(dead, week(0));
  await new Promise((r) => realTimeout(r, 50));
  assert.deepEqual(await t.who(0), ids(0, 2));
  t.env.AI.run = run;
  await runDigests(t.env, week(0));
  const all = await t.got(0);
  assert.deepEqual(all.map((d) => d.user_id), ids(0, 5));
  assert.ok(all.every((d) => JSON.parse(d.body).overview));
}
// A model that never answers costs that account its prose and nobody else anything.
{
  const t = await setup(6);
  const run = t.env.AI.run;
  let first = true;
  t.env.AI.run = () => (first ? ((first = false), new Promise(() => {})) : run());
  await runDigests(t.env, week(0));
  assert.deepEqual((await t.got(0)).map((d) => JSON.parse(d.body).overview !== null), [false, true, true, true, true, true]);
}
console.log("Digest checks passed.");
