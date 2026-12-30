// Run with npm run test:import. Imports through the real route, with an in-memory database and a stub model.
import assert from "node:assert/strict";
import app from "../src/web";
import { createSessionCookie } from "../src/session";
import { createTestDb } from "./d1";

const db = createTestDb();
/** What the stub model does when it's asked; each test sets it. */
let model: (pairs: { ids: string[]; reason: string }[]) => Promise<unknown>;
const AI = {
  run: (_: string, input: { messages: { content: string }[] }) => {
    const lines = [...input.messages[1].content.matchAll(/^\[(\w+)\] (NEW|OLD)/gm)];
    const id = (kind: string) => lines.find((l) => l[2] === kind)![1];
    return model([{ ids: [id("OLD"), id("NEW")], reason: "These disagree about where you live." }]);
  }
};
const env = { DB: db, AI, PUBLIC_URL: "https://example.test", SESSION_SECRET: "local-test" } as any;
const line = (text: string) => `[about_me] [said] [2025-03-01] ${text}`;

let users = 0;
async function newUser(...existing: string[]) {
  const id = `user${users++}`;
  await db.prepare("INSERT INTO users(id,google_sub,email) VALUES(?,?,?)").bind(id, id, id).run();
  const cookie = (await createSessionCookie(env.SESSION_SECRET, id, 0)).split(";")[0];
  const background: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => background.push(p), passThroughOnException() {}, props: {} } as any;
  const send = async (path: string, fields?: Record<string, string>, headers = {}) =>
    app.request(env.PUBLIC_URL + path, { method: fields ? "POST" : "GET", headers: { Cookie: cookie, ...headers }, body: fields && new URLSearchParams(fields) }, env, ctx);
  const bringIn = (text: string) => send("/import", { source: "ChatGPT", text });
  /** What the import page's script does with the form on the page; `js: false` presses its button instead. */
  const check = (page: string, js = true) =>
    send("/import/check", { at: /name="at" value="([^"]+)"/.exec(page)![1] }, js ? { "X-Fragment": "1" } : {});
  const memories = async () => (await db.prepare("SELECT id, content FROM memories WHERE user_id = ? ORDER BY rowid").bind(id).all<{ id: string; content: string }>()).results;
  const suggestions = async () => (await db.prepare("SELECT id FROM cleanup_suggestions WHERE user_id = ? AND status = 'pending'").bind(id).all<{ id: string }>()).results;
  if (existing.length) {
    await bringIn(existing.map(line).join("\n"));
    // Everything in this test happens within milliseconds; imports are told apart by their time.
    await db.prepare("UPDATE memories SET created_at = '2026-01-01T00:00:00.000Z' WHERE user_id = ?").bind(id).run();
  }
  return { send, bringIn, check, memories, suggestions, background };
}
/** A model call that waits until the test lets it answer. */
let asked = false;
function slowModel() {
  asked = false;
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  model = async (conflicts) => ((asked = true), await wait, { response: { conflicts } });
  return release;
}

// A first import has nothing to compare with, so its page doesn't ask for the check.
model = () => assert.fail("the import itself must not wait for the model");
let user = await newUser();
let page = await (await user.bringIn(line("Lives in Lisbon."))).text();
assert.match(page, /Brought in 1 memory</);
assert.doesNotMatch(page, /import-check/);

// With older memories the page comes back without a model call; the check it then sends brings the conflict.
user = await newUser("Lives in Lisbon.");
page = await (await user.bringIn(line("Lives in Porto."))).text();
assert.match(page, /Brought in 1 memory</);
assert.match(page, /Checking whether any of them disagree/);
assert.equal((await user.memories()).length, 2);
model = async (conflicts) => ({ response: { conflicts } });
let res = await user.check(page);
assert.equal(res.status, 200);
let answer = await res.text();
assert.match(answer, /^<h2>One of them disagrees with what Context already knew/);
assert.match(answer, /Lives in Lisbon\./);
assert.match(answer, /Lives in Porto\./);

// Checking again doesn't list it twice, also when the browser resends the request while the first is still running.
assert.equal((await (await user.check(page)).text()).split("data-conflict>").length, 2);
assert.equal((await user.suggestions()).length, 1);
const twice = await newUser("Lives in Lisbon.");
const twicePage = await (await twice.bringIn(line("Lives in Porto."))).text();
await Promise.all([twice.check(twicePage), twice.check(twicePage)]);
assert.equal((await twice.suggestions()).length, 1);

// The page of an import never arrived, and the same answer is pasted again: its own check still finds the conflict.
const lost = await newUser("Lives in Lisbon.");
await lost.bringIn(line("Lives in Porto."));
await db.prepare("UPDATE memories SET created_at = '2026-01-02T00:00:00.000Z' WHERE content = 'Lives in Porto.' AND created_at > '2026-01-01T00:00:00.000Z'").run();
const again = await (await lost.bringIn(line("Lives in Porto."))).text();
assert.match(await (await lost.check(again)).text(), /One of them disagrees/);

// Keeping one forgets the other, by a plain form post.
const [{ id }] = await user.suggestions();
const porto = (await user.memories()).find((m) => m.content === "Lives in Porto.")!;
assert.equal((await user.send(`/conflicts/${id}/keep`, { keep: porto.id })).status, 303);
assert.deepEqual((await user.memories()).map((m) => m.content), ["Lives in Porto."]);

// Without JavaScript the button leads to the page that lists the conflicts.
user = await newUser("Lives in Lisbon.");
page = await (await user.bringIn(line("Lives in Porto."))).text();
res = await user.check(page, false);
assert.deepEqual([res.status, res.headers.get("Location")], [303, "/conflicts"]);
assert.match(await (await user.send("/conflicts")).text(), /These disagree about where you live/);

// Nobody else can check, or see, this account's import.
const other = await newUser("Has a cat.");
model = () => assert.fail("nothing of this import belongs to the other account");
assert.doesNotMatch(await (await other.check(page)).text(), /Lives in/);

// Nothing disagrees.
user = await newUser("Lives in Lisbon.");
model = async () => ({ response: { conflicts: [] } });
page = await (await user.bringIn(line("Has a dog."))).text();
assert.match(await (await user.check(page)).text(), /didn’t find any that disagree with/);

// The model fails: the memories are saved, the page can say so, and trying again works.
user = await newUser("Lives in Lisbon.");
model = async () => { throw new Error("stub model failure (expected in this test)"); };
page = await (await user.bringIn(line("Lives in Porto."))).text();
assert.equal((await user.check(page)).status, 503);
res = await user.check(page, false);
assert.equal(res.status, 503);
assert.match(await res.text(), /Your memories are saved, but we couldn’t check/);
assert.equal((await user.memories()).length, 2);
model = async (conflicts) => ({ response: { conflicts } });
assert.match(await (await user.check(page)).text(), /One of them disagrees/);

// The check is registered to finish in the background if the person leaves the page.
assert.equal(user.background.length, 3);

// A memory edited or deleted before the answer arrives isn't listed as a conflict.
for (const [action, fields] of [["edit", { content: "Lives in Porto now.", category: "about_me" }], ["forget", {}]] as const) {
  user = await newUser("Lives in Lisbon.");
  page = await (await user.bringIn(line("Lives in Porto."))).text();
  const release = slowModel();
  const waiting = user.check(page);
  while (!asked) await new Promise((r) => setTimeout(r));
  await user.send(`/memories/${(await user.memories())[0].id}/${action}`, fields as Record<string, string>);
  release();
  assert.doesNotMatch(await (await waiting).text(), /data-conflict>/);
  assert.deepEqual(await user.suggestions(), []);
}

// Pasting the same answer again saves nothing twice, and adds what's new.
user = await newUser();
const pasted = [line("Lives in Lisbon."), line("Has a dog.")].join("\n");
await user.bringIn(pasted);
page = await (await user.bringIn(pasted)).text();
assert.match(page, /Nothing new to bring in<[\s\S]*We left out 2 lines that Context already has/);
assert.doesNotMatch(page, /import-check/);
page = await (await user.bringIn(`${pasted}\n${line("Plays chess.")}\n${line("Plays chess.")}`)).text();
assert.match(page, /Brought in 1 memory<[\s\S]*We left out 3 lines/);
assert.deepEqual((await user.memories()).map((m) => m.content), ["Lives in Lisbon.", "Has a dog.", "Plays chess."]);

// The connection dropped before the first page came back, so its check never ran: pasting again runs it.
user = await newUser("Lives in Lisbon.");
await user.bringIn(line("Lives in Porto."));
page = await (await user.bringIn(line("Lives in Porto."))).text();
assert.match(page, /Nothing new to bring in</);
model = async (conflicts) => ({ response: { conflicts } });
assert.match(await (await user.check(page)).text(), /One of them disagrees/);
assert.equal((await user.memories()).length, 2);
console.log("Import checks passed.");
