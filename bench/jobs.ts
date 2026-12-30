// Run with npm run test:jobs. The hourly backup job on an in-memory database, with Google faked
// and time limits and waits running 1,000 times faster.
import assert from "node:assert/strict";
import { backupUser, encryptToken, runBackups } from "../src/backup";
import { createTestDb } from "./d1";

const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((f: () => void, ms = 0) => realTimeout(f, ms / 1000)) as any;
AbortSignal.timeout = (ms) => {
  const c = new AbortController();
  realTimeout(() => c.abort(new Error("timed out")), ms / 1000);
  return c.signal;
};
const pause = (ms: number) => new Promise((r) => realTimeout(r, ms));
console.error = () => {}; // failures are expected here

const KEY = "k".repeat(40);
const enc = await encryptToken(KEY, "refresh");
const id = (i: number) => `u${String(i).padStart(4, "0")}`;

/** A database with n Pro accounts whose backup is due, and what Google saw. */
async function setup(n: number, vars: Record<string, string> = {}) {
  const db = createTestDb();
  for (let i = 0; i < n; i++) {
    await db.prepare("INSERT INTO users(id,google_sub,email,plan) VALUES(?1,?1,?1,'pro')").bind(id(i)).run();
    await db.prepare("INSERT INTO backups(user_id,refresh_token,folder_id,created_at) VALUES(?1,?2,'f_'||?1,'2026-01-01')").bind(id(i), enc).run();
  }
  const seen = { calls: 0, uploads: {} as Record<string, number>, most: 0, now: 0, files: 0 };
  let answer = (_kind: string, _user?: string): Response | "hang" | undefined => undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.calls++;
    seen.most = Math.max(seen.most, ++seen.now);
    try {
      const u = decodeURIComponent(String(url));
      const kind = u.includes("/token") ? "token" : u.includes("/upload/") ? "upload" : init.method === "DELETE" ? "delete" : u.includes("?q=") ? "list" : "folder";
      const user = (u + (kind === "upload" ? init.body : "")).match(/f_(u\d+)/)?.[1];
      await pause(1);
      const special = answer(kind, user);
      if (special === "hang") await new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
      if (special) return special;
      if (kind === "upload") seen.uploads[user!] = (seen.uploads[user!] ?? 0) + 1;
      if (kind === "list") return Response.json({ files: Array.from({ length: seen.files }, (_, i) => ({ id: "x" + i })) });
      return Response.json({ access_token: "a", id: "f_" + user, trashed: false });
    } finally {
      seen.now--;
    }
  }) as any;
  const env = { DB: db, TOKEN_ENCRYPTION_KEY: KEY, ...vars } as any;
  const done = async () => (await db.prepare("SELECT user_id FROM backups WHERE last_backup_at IS NOT NULL ORDER BY user_id").all<{ user_id: string }>()).results.map((r) => r.user_id);
  return { db, env, seen, done, answer: (f: typeof answer) => (answer = f) };
}
const PAID = { BACKUP_SUBREQUESTS: "10000" };

// Without the setting, a run stays within the 50 requests of Workers Free and finishes every account it starts.
for (const files of [0, 62, 90]) {
  const t = await setup(30);
  t.seen.files = files;
  await runBackups(t.env);
  const n = (await t.done()).length;
  assert.ok(t.seen.calls <= 50, `${t.seen.calls} requests`);
  assert.ok(n >= 5, `${n} backups`);
  const started = (await t.db.prepare("SELECT COUNT(*) AS n FROM backups WHERE last_attempt_at IS NOT NULL").first<{ n: number }>())!.n;
  assert.equal(started, n);
  assert.ok(Object.values(t.seen.uploads).every((u) => u === 2));
  // The next run carries on with the others.
  await runBackups(t.env);
  assert.ok((await t.done()).length >= n + 5);
  assert.ok(Object.values(t.seen.uploads).every((u) => u === 2));
}

// With it, one run does everyone, five at a time.
{
  const t = await setup(200, PAID);
  await runBackups(t.env);
  assert.equal((await t.done()).length, 200);
  assert.equal(t.seen.most, 5);
}

// Overlapping runs never back up an account twice.
{
  const t = await setup(100, PAID);
  await Promise.all([runBackups(t.env), runBackups(t.env), runBackups(t.env)]);
  assert.equal((await t.done()).length, 100);
  assert.ok(Object.values(t.seen.uploads).every((u) => u === 2));
}

// Accounts Google throttles or never answers don't hold up the others.
{
  const t = await setup(60, PAID);
  t.answer((kind, user) =>
    kind !== "folder" ? undefined : user === id(3) ? new Response("{}", { status: 429 }) : user === id(4) ? "hang" : user === id(5) ? Response.json({ error: { errors: [{ reason: "userRateLimitExceeded" }] } }, { status: 403 }) : undefined
  );
  await runBackups(t.env);
  const done = await t.done();
  assert.equal(done.length, 57);
  for (const i of [3, 4, 5]) assert.ok(!done.includes(id(i)));
  const failed = await t.db.prepare("SELECT last_error, needs_reconnect FROM backups WHERE user_id = ?").bind(id(5)).first<any>();
  assert.match(failed.last_error, /try again/);
  assert.equal(failed.needs_reconnect, 0);
}

// Throttled once, a backup waits and still goes through, without uploading anything twice.
{
  const t = await setup(5, PAID);
  let left = 5;
  t.answer((kind) => (kind === "upload" && left-- > 0 ? new Response("{}", { status: 429, headers: { "Retry-After": "1" } }) : undefined));
  await runBackups(t.env);
  assert.equal((await t.done()).length, 5);
  assert.ok(Object.values(t.seen.uploads).every((u) => u === 2));
}

// Google throttling everyone ends the run early; the accounts not reached keep their place.
{
  const t = await setup(200, PAID);
  t.answer(() => new Response("{}", { status: 429 }));
  await runBackups(t.env);
  const tried = (await t.db.prepare("SELECT COUNT(*) AS n FROM backups WHERE last_attempt_at IS NOT NULL").first<{ n: number }>())!.n;
  assert.ok(tried >= 10 && tried < 20, `${tried} tried`);
}

// Trouble while deleting old files doesn't undo a finished backup.
{
  const t = await setup(1, PAID);
  t.answer((kind) => (kind === "list" ? "hang" : undefined));
  await runBackups(t.env);
  assert.equal((await t.done()).length, 1);
}

// Big accounts are backed up one at a time.
{
  const t = await setup(4, PAID);
  await t.db.prepare("INSERT INTO memories(id,user_id,content,category,source,created_at,updated_at) SELECT id, id, replace(hex(zeroblob(5000000)),'00','x'), 'current', 'Claude', '2026-01-01', '2026-01-01' FROM users").run();
  await runBackups(t.env);
  assert.equal((await t.done()).length, 4);
  assert.equal(t.seen.most, 1);
}

// A run stops starting accounts after 10 minutes; the next one takes the rest.
{
  const t = await setup(100, PAID);
  const now = Date.now;
  let clock = now();
  Date.now = () => clock;
  t.answer((kind) => ((clock += kind === "token" ? 60_000 : 0), undefined));
  await runBackups(t.env);
  Date.now = now;
  const n = (await t.done()).length;
  assert.ok(n >= 10 && n <= 15, `${n} done`);
  await runBackups(t.env);
  assert.equal((await t.done()).length, 100);
}

// A run cut off half way: its unfinished accounts are retried after 6 hours, the others by the next run.
{
  const t = await setup(20, PAID);
  t.answer(() => (t.seen.calls > 30 ? "hang" : undefined));
  const limit = AbortSignal.timeout;
  AbortSignal.timeout = () => new AbortController().signal; // the cut-off run never gets to clean up
  void runBackups(t.env);
  await pause(100);
  AbortSignal.timeout = limit;
  t.answer(() => undefined);
  const before = (await t.done()).length;
  await runBackups(t.env);
  assert.ok(before > 0 && (await t.done()).length === 15, `${before}, ${(await t.done()).length}`);
  await t.db.prepare("UPDATE backups SET last_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ', last_attempt_at, '-7 hours') WHERE last_backup_at IS NULL").run();
  await runBackups(t.env);
  assert.equal((await t.done()).length, 20);
}

// "Back up now" has no limits or retries, as before.
{
  const t = await setup(1);
  t.answer((kind) => (kind === "list" ? new Response("{}", { status: 429 }) : undefined));
  assert.equal(await backupUser(t.env, id(0)), null);
  assert.equal(t.seen.calls, 5);
}
console.log("Hourly backup checks passed.");
