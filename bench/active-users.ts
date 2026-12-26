// Run with npm run test:active-users. The daily, weekly and monthly numbers on /stats, on an in-memory
// database, against a slow but obvious count: for every day, look at every user's days one by one.
import assert from "node:assert/strict";
import { activeUsers } from "../src/funnel";
import { createTestDb } from "./d1";

const DAY = 86_400_000;
const realNow = Date.now;
const MIDNIGHT = Date.UTC(2026, 2, 1); // 1 March: the windows cross the end of February.
const date = (ago: number, now = MIDNIGHT) => new Date(now - ago * DAY).toISOString().slice(0, 10);

/** `uses` maps a user to how many days ago they were active, counted from MIDNIGHT's day (negative: in the future). */
async function check(uses: Record<string, number[]>, now = MIDNIGHT, name = "") {
  const db = createTestDb();
  for (const [user, agos] of Object.entries(uses))
    for (const ago of agos) await db.prepare("INSERT OR IGNORE INTO user_days VALUES (?, ?)").bind(date(ago), user).run();
  const sets = Object.values(uses).map((agos) => new Set(agos.map((ago) => date(ago))));
  const active = (ago: number, window: number) =>
    sets.filter((days) => Array.from({ length: window }, (_, i) => date(ago + i, now)).some((d) => days.has(d))).length;
  const days = Array.from({ length: 30 }, (_, i) => 29 - i).map((ago) => ({ day: date(ago, now), dau: active(ago, 1), wau: active(ago, 7), mau: active(ago, 30) }));
  const { dau, wau, mau } = days[29];
  Date.now = () => now;
  try {
    assert.deepEqual(await activeUsers(db), { dau, wau, mau, days }, name);
  } finally {
    Date.now = realNow;
  }
}

await check({}, MIDNIGHT, "nobody at all");
await check({ a: [0] }, MIDNIGHT, "one user, today only");
await check({ a: [29], b: [58], c: [59], d: [400] }, MIDNIGHT, "edges of the 59 days");
await check({ a: [-1], b: [-1, 0], c: [-40, 10] }, MIDNIGHT, "days in the future");
await check({ a: Array.from({ length: 90 }, (_, i) => i) }, MIDNIGHT, "active every day");
for (const gap of [1, 6, 7, 8, 29, 30, 31]) for (const from of [0, 3, 27]) await check({ a: [from, from + gap], b: [from + gap] }, MIDNIGHT, `gap of ${gap} days`);

// The last moment of a day and the first of the next.
const everyone = { a: [0, 1, 8], b: [1, 7, 31], c: [6, 30], d: [-1, 29] };
await check(everyone, MIDNIGHT - 1, "just before midnight UTC");
await check(everyone, MIDNIGHT, "midnight UTC");

for (let seed = 1; seed <= 200; seed++) {
  let x = seed;
  const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
  const often = random();
  const uses: Record<string, number[]> = {};
  for (let u = 0; u < random() * 30; u++) uses[`user-${u}`] = Array.from({ length: 70 }, (_, i) => i - 3).filter(() => random() < often * random());
  await check(uses, MIDNIGHT + Math.floor(random() * DAY), `random ${seed}`);
}

// Each day is read once, through the primary key.
{
  const queries: string[] = [];
  const db = createTestDb();
  await activeUsers({ prepare: (q: string) => (queries.push(q), db.prepare(q)) } as D1Database);
  assert.equal(queries.length, 1);
  const plan = (await db.prepare(`EXPLAIN QUERY PLAN ${queries[0]}`).bind("2026-01-01").all<{ detail: string }>()).results.map((r) => r.detail);
  assert.deepEqual(plan, ["SEARCH user_days USING PRIMARY KEY (day>?)"]);
}
console.log("active users: all checks passed");
