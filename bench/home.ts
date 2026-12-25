// Run with npm run test:home. Reads the memories page through the real routes, with an in-memory database.
import assert from "node:assert/strict";
import app from "../src/web";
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

console.log("Memories page checks passed.");
