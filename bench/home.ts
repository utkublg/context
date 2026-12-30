// Run with npm run test:home. Reads the memories page through the real routes, with an in-memory database.
import assert from "node:assert/strict";
import app from "../src/web";
import { CATEGORIES, MAX_CONTENT } from "../src/memories";
import { FULL_LIST } from "../src/views";
import { createSessionCookie } from "../src/session";
import { createTestDb } from "./d1";

const db = createTestDb();
const env = { DB: db, PUBLIC_URL: "https://example.test", SESSION_SECRET: "local-test" } as any;
const count = (text: string, part: string) => text.split(part).length - 1;

async function newUser(id: string) {
  await db.prepare("INSERT INTO users(id,google_sub,email) VALUES(?,?,?)").bind(id, id, id).run();
  const cookie = (await createSessionCookie(env.SESSION_SECRET, id, 0)).split(";")[0];
  let n = 0;
  return {
    /** Adds a memory; the later ones are older. */
    add: (content: string, category = "goals", explicit = 1, at = new Date(Date.UTC(2026, 0, 1) - n * 60_000).toISOString()) =>
      db
        .prepare(`INSERT INTO memories (id,user_id,content,category,source,explicit,confidence,status,created_at,updated_at) VALUES (?1,?2,?3,?4,'Claude',?5,1,'active',?6,?6)`)
        .bind(`${id}x${n++}`, id, content, category, explicit, at)
        .run(),
    send: async (path: string, fields?: Record<string, string>, headers = {}) =>
      app.request(env.PUBLIC_URL + path, { method: fields ? "POST" : "GET", headers: { Cookie: cookie, ...headers }, body: fields && new URLSearchParams(fields) }, env)
  };
}
const FRAGMENT = { "X-Fragment": "1" };

// One edit box on the page, whatever the number of memories; each card links to a page that has its own.
const small = await newUser("small");
await small.add(`Says "hi" & </textarea><b>bye</b>`, "people");
await small.add("Runs a half marathon in April.");
const page = await (await small.send("/")).text();
assert.equal(count(page, "<textarea"), 1);
assert.equal(count(page, `<div class="card" data-memory=`), 3); // two in the list, one on the screen
assert.match(page, /data-memory="smallx0" data-category="people"/);
const edit = await (await small.send("/memories/smallx0/edit")).text();
assert.match(edit, /<form class="edit-form stack" method="post" action="\/memories\/smallx0\/edit">/);
assert.match(edit, /aria-label="Memory">Says &quot;hi&quot; &amp; &lt;\/textarea&gt;&lt;b&gt;bye&lt;\/b&gt;<\/textarea>/);
assert.match(edit, /<option value="people" selected>/);
assert.equal((await small.send("/memories/smallx0/edit", { content: "Says hello.", category: "about_me" })).status, 302);
assert.match(await (await small.send("/")).text(), /Says hello\./);
const other = await newUser("other");
assert.equal((await other.send("/memories/smallx0/edit")).status, 404);
assert.equal((await app.request(env.PUBLIC_URL + "/memories/smallx0/edit", {}, env)).status, 302); // signed out

// An edit can be as long as the box allows, counting a line break once as the box does, and no longer.
const edited = (content: string, headers = {}) => small.send("/memories/smallx1/edit", { content, category: "goals" }, headers);
const saved = async () => (await db.prepare(`SELECT content FROM memories WHERE id = 'smallx1'`).first<{ content: string }>())!.content;
const lines = "ab\n".repeat(MAX_CONTENT / 3) + "cd";
assert.equal(lines.length, MAX_CONTENT);
assert.equal((await edited(lines.replaceAll("\n", "\r\n"), FRAGMENT)).status, 200);
assert.equal(await saved(), lines);
for (const headers of [FRAGMENT, {}]) {
  const refused = await edited("x".repeat(MAX_CONTENT + 1), headers);
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), /up to 500 characters\. This one has 501\./);
}
assert.equal((await edited("  ", FRAGMENT)).status, 400);
assert.equal(await saved(), lines);
// Signed out, a page's background request is told so; a plain one goes to sign in.
for (const [headers, status] of [[FRAGMENT, 401], [{}, 302]] as const)
  assert.equal((await app.request(env.PUBLIC_URL + "/memories/smallx1/forget", { method: "POST", headers }, env)).status, status);

// Up to FULL_LIST memories the page has them all, with nothing to load.
const big = await newUser("big");
const add = (i: number) =>
  i % 3
    ? big.add(`Fact ${i}${i % 50 ? "" : " kayak"}`, CATEGORIES[i % 4], i % 5 ? 1 : 0)
    : big.add(`Imported fact ${i}`, "decisions", 1, "2025-06-01T00:00:00.000Z"); // an import: all of them have the same time
for (let i = 0; i < FULL_LIST; i++) await add(i);
const listOf = (text: string) => text.slice(text.indexOf('<section id="list">'));
const idsIn = (text: string) => [...text.matchAll(/<div id="m-(\w+)">/g)].map((m) => m[1]);
const linksIn = (text: string) => [...text.matchAll(/href="(\/memories\/list[^"]*)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));
const full = await (await big.send("/")).text();
assert.equal(idsIn(full).length, FULL_LIST);
assert.equal(linksIn(full).length, 0);

/** Every id, in page order, once all parts are in place of their links, as the page's script puts them. */
async function loadAll(text: string, between?: (part: string, n: number) => Promise<unknown>) {
  for (let n = 0, link; (link = linksIn(text)[0]); n++) {
    const res = await big.send(link, undefined, FRAGMENT);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    const part = await res.text();
    assert.ok(!part.includes("<html"));
    text = text.replace(/<p class="show-more"[^]*?<\/p>/, () => part);
    await between?.(part, n);
  }
  return idsIn(text);
}
const activeIds = async (query = "") => {
  const { results } = await db.prepare(`SELECT id, category FROM memories WHERE user_id = 'big' AND content LIKE ? ORDER BY explicit DESC, updated_at DESC, rowid`).bind(`%${query}%`).all<{ id: string; category: string }>();
  return CATEGORIES.flatMap((c) => results.filter((m) => m.category === c).map((m) => m.id));
};

// Above it, the parts add up to the same list in the same order, also when many memories have the same time.
for (let i = FULL_LIST; i < 900; i++) await add(i);
let first = await (await big.send("/")).text();
assert.ok(idsIn(first).length < 120);
assert.match(first, /<span id="count">900<\/span>/);
assert.deepEqual(await loadAll(listOf(first)), await activeIds());
// Every block on the card has its memory in the page.
for (const [, id] of first.matchAll(/data-pick="(\w+)"/g)) assert.ok(idsIn(first).includes(id), id);
// The categories show their full counts.
for (const c of new Set(CATEGORIES.slice(0, 4))) {
  const n = (await db.prepare(`SELECT COUNT(*) AS n FROM memories WHERE user_id = 'big' AND category = ?`).bind(c).first<{ n: number }>())!.n;
  assert.match(first, new RegExp(`data-category="${c}" open>\\s*<summary><h2>[^<]*<small>${n}</small>`));
}
// Without JavaScript the link opens a page with the next part and a link to the one after it.
const [link] = linksIn(first);
const second = await (await big.send(link)).text();
assert.match(second, /<html/);
assert.equal(idsIn(second).length, 50);
assert.equal(linksIn(second).length, 1);
assert.equal(idsIn(await (await other.send(link, undefined, FRAGMENT)).text()).length, 0);
// Addresses nobody links to: nothing, or the whole run from its start.
for (const left of ["", "x", "-5", "0"]) assert.equal(idsIn(await (await big.send(`/memories/list?category=decisions&left=${left}`, undefined, FRAGMENT)).text()).length, 0);
assert.equal(idsIn(await (await big.send("/memories/list?category=decisions&left=99999", undefined, FRAGMENT)).text()).length, 50);
assert.equal((await big.send("/memories/list?category=nope")).status, 302);

// Forgetting, changing and adding memories between two parts never skips one that is still to come.
const loaded = idsIn(first);
const expected = new Set(await activeIds());
const seen = await loadAll(listOf(first), async (part, n) => {
  if (n % 3 === 0) {
    const id = idsIn(part).at(-1)!; // the last one on the page, right before the next part
    assert.equal((await big.send(`/memories/${id}/forget`, {}, FRAGMENT)).status, 204);
  } else if (n % 3 === 1) {
    assert.equal((await big.send(`/memories/${idsIn(part)[0]}/edit`, { content: "Changed", category: "goals" }, FRAGMENT)).status, 200);
  } else await big.add("New", "decisions", 1, new Date(Date.UTC(2026, 5, 1)).toISOString());
});
for (const id of expected) assert.ok(seen.includes(id), `${id} was skipped`);
assert.equal(seen.length, new Set(seen).size);
assert.ok(loaded.length < seen.length);

// A search looks at all memories, and one with many results comes in parts of those.
const found = await (await big.send("/?q=kayak")).text();
assert.equal(linksIn(found).length, 0);
assert.deepEqual(idsIn(listOf(found)).sort(), (await activeIds("kayak")).sort());
const many = await (await big.send("/?q=fact")).text();
assert.ok(linksIn(many).length > 0);
assert.ok(linksIn(many).every((l) => l.includes("q=fact")));
assert.deepEqual(new Set(await loadAll(listOf(many))), new Set(await activeIds("fact")));

// One card, for a link to a memory that isn't on the page.
const last = (await activeIds()).at(-1)!;
assert.match(await (await big.send(`/memories/${last}`, undefined, FRAGMENT)).text(), new RegExp(`^<div class="card" data-memory="${last}"`));
assert.equal((await other.send(`/memories/${last}`, undefined, FRAGMENT)).status, 404);

console.log("Memories page checks passed.");
