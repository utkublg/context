// Run with npm run test:search-timeout. A search must answer in time when Workers AI or Vectorize
// is slow, hangs or fails late. Uses only an in-memory database and stand-ins for both services.
import assert from "node:assert/strict";
import { insertMemories, listActive, searchMemories } from "../src/memories";
import { EMBED_MODEL, hybridSearch, MEANING_BUDGET_MS } from "../src/semantic";
import { searchThreads } from "../src/thread-search";
import { createTestDb } from "./d1";

const unhandled: unknown[] = [];
process.on("unhandledRejection", (e) => unhandled.push(e));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const QUERY = "dinner";

/** `total` memories that keywords can't find for QUERY; every vector is the same, so meaning finds them all. */
async function setup(total: number, ai: (texts: string[]) => Promise<void>, vectorize = async () => {}) {
  const db = createTestDb();
  await db.prepare("INSERT INTO users(id,google_sub,email,plan) VALUES('u','u','u','pro')").run();
  const facts = ["Asked about dinner once", ...Array.from({ length: total - 1 }, (_, i) => `Is vegetarian, note ${i}`)];
  await insertMemories(db, "u", facts.map((content) => ({ content, category: "preferences" as const, explicit: true })), "Test");
  await db.prepare("INSERT INTO threads(id,user_id,title,status,created_at,updated_at) VALUES('t','u','Menu','active','2026-01-01','2026-01-01')").run();
  await db.prepare("INSERT INTO checkpoints(id,thread_id,user_id,source,body,created_at) VALUES('c','t','u','Test',?,'2026-01-01')").bind(JSON.stringify({ state: "Menu drafted" })).run();
  const upserts: string[] = [];
  const index = {
    query: async () => (await vectorize(), { matches: [] }),
    upsert: async (xs: { id: string }[]) => (await vectorize(), void upserts.push(...xs.map((x) => x.id)))
  };
  const env = {
    DB: db,
    AI: { run: async (_: string, { text }: { text: string[] }) => (await ai(text), { data: text.map(() => [1, 0]) }) },
    VECTORS: index,
    THREAD_VECTORS: index
  } as any;
  const embedded = async () =>
    (await db.prepare("SELECT (SELECT COUNT(*) FROM memories WHERE embedded_with = ?1) + (SELECT COUNT(*) FROM checkpoints WHERE embedded_with = ?1) n").bind(EMBED_MODEL).first<{ n: number }>())!.n;
  const search = async () => {
    const memories = await listActive(db, "u");
    const started = Date.now();
    // Like search_context: memories and threads at the same time.
    const [hits, threads] = await Promise.all([hybridSearch(env, "u", memories, QUERY, 10), searchThreads(env, "u", "pro", QUERY, 3)]);
    return { ms: Date.now() - started, hits, threads, keyword: searchMemories(memories, QUERY, 10) };
  };
  return { search, embedded, upserts };
}
const inBudget = (ms: number) => assert.ok(ms >= MEANING_BUDGET_MS - 20 && ms < MEANING_BUDGET_MS + 300, `took ${ms} ms`);

// Normal: everything is embedded and found by meaning, well inside the budget.
let t = await setup(300, async () => {});
let r = await t.search();
assert.equal(r.hits.length, 10);
assert.equal(r.threads.length, 1);
assert.equal(await t.embedded(), 301);

// Workers AI answers after the search gave up: keywords in time, and nothing is written afterwards.
t = await setup(120, () => sleep(MEANING_BUDGET_MS + 500).then(() => {}));
r = await t.search();
inBudget(r.ms);
assert.ok(r.keyword.length > 0);
assert.deepEqual(r.hits, r.keyword);
await sleep(1_000);
assert.deepEqual([t.upserts.length, await t.embedded()], [0, 0]);

// Workers AI fails after the search gave up: no unhandled rejection.
t = await setup(120, async () => { await sleep(MEANING_BUDGET_MS + 200); throw new Error("late failure"); });
r = await t.search();
inBudget(r.ms);
assert.deepEqual(r.hits, r.keyword);
await sleep(500);

// Vectorize hangs: same.
t = await setup(120, async () => {}, () => sleep(MEANING_BUDGET_MS + 500).then(() => {}));
r = await t.search();
inBudget(r.ms);
assert.deepEqual(r.hits, r.keyword);
await sleep(1_500);

// A slow day with a backlog: each search embeds what fits, saves it and still finds things by meaning.
t = await setup(300, (texts) => sleep(texts.length > 1 ? 450 : 50).then(() => {}));
r = await t.search();
assert.ok(r.ms < MEANING_BUDGET_MS, `took ${r.ms} ms`);
assert.equal(r.hits.length, 10);
const first = await t.embedded();
assert.ok(first >= 100, `${first} embedded`);
await t.search();
assert.ok((await t.embedded()) === 301 || (await t.embedded()) > first);
assert.equal(new Set(t.upserts).size, t.upserts.length, "nothing is embedded twice");

assert.deepEqual(unhandled, []);
console.log("Search time limit: all checks passed.");
