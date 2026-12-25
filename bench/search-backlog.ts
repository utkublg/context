// Run with npm run test:search-backlog. The first searches after an import or an upgrade embed a
// backlog. Uses only an in-memory database and stand-ins for Workers AI and Vectorize.
import assert from "node:assert/strict";
import { insertMemories, listActive, searchMemories } from "../src/memories";
import { EMBED_MODEL, hybridSearch } from "../src/semantic";
import { searchThreads } from "../src/thread-search";
import { createTestDb } from "./d1";

const QUERY = "dinner";
async function setup(total: number, fails: (batch: number) => boolean = () => false) {
  const db = createTestDb();
  await db.prepare("INSERT INTO users(id,google_sub,email,plan) VALUES('u','u','u','pro')").run();
  const facts = ["Asked about dinner once", ...Array.from({ length: total - 1 }, (_, i) => `Is vegetarian, note ${i}`)];
  await insertMemories(db, "u", facts.map((content) => ({ content, category: "preferences" as const, explicit: true })), "Test");
  const seen = { batches: 0, rows: 0, running: 0, most: 0, saved: [] as string[] };
  const env = {
    DB: db,
    AI: {
      run: async (_: string, { text }: { text: string[] }) => {
        if (text[0] !== QUERY) {
          seen.rows += text.length;
          const batch = ++seen.batches;
          seen.most = Math.max(seen.most, ++seen.running);
          await new Promise((r) => setTimeout(r, 20));
          seen.running--;
          if (fails(batch)) throw new Error("batch failed");
        }
        return { data: text.map(() => [1, 0]) };
      }
    },
    VECTORS: {
      query: async () => ({ matches: seen.saved.slice(0, 50).map((id) => ({ id, score: 1 })) }),
      upsert: async (xs: { id: string }[]) => void seen.saved.push(...xs.map((x) => x.id))
    }
  } as any;
  env.THREAD_VECTORS = env.VECTORS;
  const embedded = async () => (await db.prepare("SELECT COUNT(*) n FROM memories WHERE embedded_with = ?").bind(EMBED_MODEL).first<{ n: number }>())!.n;
  const search = async () => hybridSearch(env, "u", await listActive(db, "u"), QUERY, 10);
  return { db, env, seen, embedded, search };
}

// 700 memories: 300 per search, their batches side by side, each memory embedded once, and saved
// before the search answers so that the next one, started at once, doesn't embed them again.
let t = await setup(700);
for (const [embedded, batches] of [[300, 6], [600, 12], [700, 14], [700, 14]]) {
  assert.equal((await t.search()).length, 10);
  assert.deepEqual([await t.embedded(), t.seen.rows, t.seen.batches], [embedded, embedded, batches]);
}
assert.equal(t.seen.most, 6);
assert.equal(new Set(t.seen.saved).size, 700);

// One batch fails: the others are used and saved, and the next search embeds only what's missing.
t = await setup(300, (batch) => batch === 2);
assert.equal((await t.search()).length, 10);
assert.equal(await t.embedded(), 250);
await t.search();
assert.deepEqual([await t.embedded(), t.seen.rows, new Set(t.seen.saved).size], [300, 350, 300]);

// Workers AI is down, the query included: keywords, and no batch of the backlog is tried.
t = await setup(120);
const run = t.env.AI.run;
t.env.AI.run = async (model: string, input: { text: string[] }) => {
  if (input.text[0] === QUERY) throw new Error("down");
  return run(model, input);
};
assert.deepEqual(await t.search(), searchMemories(await listActive(t.db, "u"), QUERY, 10));
assert.equal(t.seen.batches, 0);

// Every batch fails: keywords, as before, and nothing is marked as embedded.
t = await setup(120, () => true);
assert.deepEqual(await t.search(), searchMemories(await listActive(t.db, "u"), QUERY, 10));
assert.deepEqual([await t.embedded(), t.seen.saved.length], [0, 0]);

// Checkpoints of work threads: the same.
t = await setup(1);
await t.db.prepare("INSERT INTO threads(id,user_id,title,status,created_at,updated_at) VALUES('t','u','Menu','active','2026-01-01','2026-01-01')").run();
for (let i = 0; i < 120; i++) {
  await t.db.prepare("INSERT INTO checkpoints(id,thread_id,user_id,source,body,created_at) VALUES(?,'t','u','Test',?,'2026-01-01')").bind(`c${i}`, JSON.stringify({ state: "Menu drafted" })).run();
}
assert.equal((await searchThreads(t.env, "u", "pro", QUERY)).length, 1);
assert.deepEqual([t.seen.rows, t.seen.most, t.seen.saved.length], [100, 2, 100]);

console.log("Search backlog: all checks passed.");
