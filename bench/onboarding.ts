// Run with npm run test:onboarding. The import_memories tool, the setup checklist, the plans page and
// the tracking of Pro links, with an in-memory database, local MCP transports and a stub Stripe.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildMcpServer } from "../src/mcp";
import app from "../src/web";
import { deleteUserData } from "../src/memories";
import { proStats } from "../src/pro-interest";
import { createSessionCookie } from "../src/session";
import { consentPage } from "../src/views";
import { createTestDb } from "./d1";

const db = createTestDb();
const env = {
  DB: db, PUBLIC_URL: "https://example.test", SESSION_SECRET: "local-test", ADMIN_EMAILS: "admin",
  STRIPE_SECRET_KEY: "x", STRIPE_PRICE_MONTHLY: "m", STRIPE_PRICE_YEARLY: "y"
} as any;
const BROWSER = { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0" };

const tasks: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => tasks.push(p), passThroughOnException() {}, props: {} } as any;
async function request(path: string, cookie = "", fields?: Record<string, string>, headers: Record<string, string> = BROWSER) {
  const res = await app.request(env.PUBLIC_URL + path, { method: fields ? "POST" : "GET", headers: { ...headers, Cookie: cookie }, body: fields && new URLSearchParams(fields) }, env, ctx);
  await Promise.all(tasks.splice(0));
  return res;
}
async function newUser(id: string, plan = "free") {
  await db.prepare("INSERT INTO users(id,google_sub,email,plan) VALUES(?,?,?,?)").bind(id, id, id, plan).run();
  const cookie = (await createSessionCookie(env.SESSION_SECRET, id, 0)).split(";")[0];
  return (path: string, fields?: Record<string, string>, headers?: Record<string, string>) => request(path, cookie, fields, headers);
}
async function connect(userId: string, clientName: string) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await buildMcpServer(env, { userId, clientName }).connect(b);
  await client.connect(a);
  return {
    tools: (await client.listTools()).tools.map((t) => t.name),
    call: async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0].text
  };
}
const events = async (user: string) =>
  (await db.prepare("SELECT event, place, times FROM pro_events WHERE user_id = ? ORDER BY event, place").bind(user).all<{ event: string; place: string; times: number }>()).results.map((e) => `${e.event}:${e.place}:${e.times}`);

// --- import_memories ---
const ann = await newUser("ann");
const chat = await connect("ann", "ChatGPT");
const claude = await connect("ann", "Claude");
assert.ok(chat.tools.includes("import_memories"));
assert.equal(chat.tools.length, 10);
assert.ok(!claude.tools.includes("import_memories")); // Anthropic's directory policy
assert.equal(claude.tools.length, 9);
assert.deepEqual((await connect("ann", "Muse")).tools, claude.tools); // Its submission, in review, lists nine tools
for (const [tool, args] of [["get_context", {}], ["search_context", { query: "food" }]] as const) {
  assert.match(await chat.call(tool, args), /Update Context with my memories/);
  assert.doesNotMatch(await claude.call(tool, args), /import_memories|Update Context/);
}
const facts = [
  { content: "Is vegetarian.", category: "preferences", explicit: true, learned_on: "2025-03-01" },
  { content: "Lives in Lisbon.", category: "about_me", explicit: false, learned_on: "sometime" },
  { content: "Is vegetarian.", category: "preferences", explicit: true }
];
assert.match(await chat.call("import_memories", { memories: facts }), /Saved 2 memories, and skipped 1 that/);
assert.match(await chat.call("import_memories", { memories: facts }), /Saved 0 memories, and skipped 3 that/);
const saved = (await db.prepare("SELECT content, source, explicit, learned_on FROM memories WHERE user_id = 'ann' ORDER BY rowid").all()).results;
assert.deepEqual(saved.map((m) => ({ ...m })), [
  { content: "Is vegetarian.", source: "ChatGPT", explicit: 1, learned_on: "2025-03-01" },
  { content: "Lives in Lisbon.", source: "ChatGPT", explicit: 0, learned_on: null }
]);
assert.ok((await db.prepare("SELECT first_ai_save_at AS at FROM users WHERE id = 'ann'").first<{ at: string }>())!.at);
assert.match(await chat.call("search_context", { query: "zebra" }), /No matching memories/);
assert.match(await chat.call("get_context", { category: "goals" }), /No memories in this category/);

// --- The plans page: once per account, on a plain visit to the home page ---
let res = await ann("/");
assert.equal(res.headers.get("Location"), "/welcome");
const plans = await (await ann("/welcome")).text();
assert.match(plans, /Continue with Free/);
assert.match(plans, /name="interval" value="year"/);
assert.equal((await ann("/")).status, 200);
assert.equal((await ann("/welcome/free", {})).headers.get("Location"), "/");
assert.deepEqual(await events("ann"), ["free:welcome:1", "offer:welcome:1"]);
// Not in the middle of something, not for Pro, and not when billing is off.
const ben = await newUser("ben");
for (const path of ["/?q=food", "/?from=setup", "/?app=claude", "/import"]) assert.equal((await ben(path)).status, 200, path);
const pat = await newUser("pat", "pro");
assert.equal((await pat("/")).status, 200);
assert.equal((await pat("/welcome")).headers.get("Location"), "/");
env.STRIPE_SECRET_KEY = "";
assert.equal((await ben("/")).status, 200);
env.STRIPE_SECRET_KEY = "x";
assert.match((await request("/welcome")).headers.get("Location")!, /^\/login/);

// --- Pro links ---
res = await request("/pro?from=landing");
assert.equal(res.headers.get("Location"), "/login?next=%2Fpro%3Ffrom%3Dlanding");
await request("/pro?from=landing", "", undefined, { "User-Agent": "Googlebot/2.1" });
assert.equal((await ben("/pro?from=landing")).headers.get("Location"), "/account");
await ben("/pro?from=nonsense");
await ben("/account");
assert.deepEqual(await events(""), ["link:landing:1"]);
assert.deepEqual(await events("ben"), ["account:account:1", "link:landing:1"]);
assert.match(await (await ben("/history")).text(), /\/pro\?from=history/);

// --- Checkout is counted only once Stripe has a page to send them to ---
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => Response.json({ url: "https://checkout.test/" })) as any;
res = await ben("/billing/checkout", { interval: "year", from: "welcome" });
assert.equal(res.headers.get("Location"), "https://checkout.test/");
globalThis.fetch = (async () => Response.json({ error: { message: "no" } }, { status: 400 })) as any;
assert.equal((await ben("/billing/checkout", { interval: "month" })).status, 500);
globalThis.fetch = realFetch;
assert.ok((await events("ben")).includes("checkout:welcome:1"));
assert.ok(!(await events("ben")).some((e) => e.startsWith("checkout:account")));
const stats = await proStats(db);
assert.deepEqual(stats.users, { offer: 1, free: 1, link: 1, account: 1, checkout: 1 });
assert.deepEqual(stats.links.map((l) => [l.place, l.users, l.signedOut]), [["landing", 1, 1]]);
const admin = await newUser("admin");
assert.match(await (await admin("/stats")).text(), /Interest in Pro/);

// --- The setup checklist: one message for apps that can import, copy and paste for Claude ---
const app1 = (id: string, name: string) => db.prepare("INSERT INTO user_apps(user_id,app,connected_at) VALUES(?,?,'2026-12-01')").bind(id, name).run();
await app1("ben", "ChatGPT");
const setup = await (await ben("/?from=setup")).text();
assert.match(setup, /Open a new chat in ChatGPT/);
assert.match(setup, /1 of 6 done/);
const cat = await newUser("cat");
await app1("cat", "Claude");
const claudeSetup = await (await cat("/?from=setup")).text();
assert.doesNotMatch(claudeSetup, /import-phrase/);
assert.match(claudeSetup, /href="\/import">Bring in my memories/);

// --- The consent page points to the same message, never to plans ---
const consent = async (importer: boolean) =>
  String(await consentPage({ clientId: "c", clientName: "ChatGPT" } as any, { redirectUri: "https://chatgpt.com/cb" } as any, "h", "a@b.c", "/authorize", importer));
assert.match(await consent(true), /Update Context with my memories/);
assert.doesNotMatch(await consent(false), /Update Context with my memories/);
assert.doesNotMatch(await consent(true), /\$5|plan/i);

await deleteUserData(db, "ben");
assert.deepEqual(await events("ben"), []);
console.log("onboarding: ok");
