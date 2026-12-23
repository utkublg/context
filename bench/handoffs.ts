// Run with npm run test:handoffs. Uses only an in-memory database and local MCP transports.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { buildMcpServer } from "../src/mcp";
import app from "../src/web";
import { createSessionCookie } from "../src/session";
import { exportThreads } from "../src/threads";
import { handoffStats, projectFacts } from "../src/handoffs";
import { createTestDb } from "./d1";

const db = createTestDb();
const env = { DB: db, PUBLIC_URL: "https://example.test", SESSION_SECRET: "local-test" } as any;
for (const id of ["owner", "other"]) {
  await db.prepare("INSERT INTO users(id,google_sub,email,plan) VALUES(?,?,?,'pro')").bind(id,id,id).run();
}
async function connect(appName: string) {
  const server = buildMcpServer(env, {userId: "owner", clientName: appName});
  const [a,b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await server.connect(b);
  await client.connect(a);
  return async (name: string, args: Record<string, unknown>) => {
    const res = await client.callTool({name, arguments: args});
    const output = (res.content as {text:string}[])[0].text;
    assert.ok(!res.isError, output);
    return output;
  };
}
const chat = await connect("ChatGPT");
const claude = await connect("Claude");
const save = (value: string) => chat("checkpoint", { title: "Launch plan", state: "Draft pricing is ready.", next_steps: ["Check costs"],
  project_facts: [{ label: "Budget", value }] });
assert.match(await save("100 euros"), /fresh chat/);
const [thread] = await exportThreads(db, "owner");
await save("200 euros");
assert.match(await chat("resume", {thread: thread.id}), /Budget: 100 euros/);
assert.doesNotMatch(await claude("resume", {thread: thread.id}), /200 euros/);
assert.deepEqual(await projectFacts(db,"other",thread.id),[]);
async function page(userId: string, suffix = "", fields?: Record<string,string>) {
  const cookie = (await createSessionCookie(env.SESSION_SECRET,userId,0)).split(";")[0];
  return app.request(env.PUBLIC_URL + "/work/" + thread.id + suffix, {
    method: fields ? "POST" : "GET", headers: {Cookie: cookie},
    body: fields ? new URLSearchParams(fields) : undefined
  },env);
}
assert.equal((await page("other")).status,404);
const html = await (await page("owner")).text();
assert.match(html,/Copy brief/);
assert.match(html,/One of your AI apps wants to change this to: 200 euros/);
const accept = {label:"Budget",value:"100 euros",proposal:"200 euros",action:"accept"};
assert.equal((await page("other","/pins",accept)).status,404);
assert.equal((await page("owner","/pins",accept)).status,303);
assert.match(await chat("resume",{thread:thread.id}), /Budget: 200 euros/);
await page("owner","/feedback",{answer:"decision"});
const stats = await handoffStats(db);
assert.deepEqual([stats.saved_users,stats.resumed,stats.same,stats.cross,stats.repeated],[1,1,1,1,0]);
assert.equal(stats.feedback[0].answer,"decision");
await db.prepare("INSERT INTO handoff_days VALUES ('owner',date('now','-1 day'),'same')").run();
assert.equal((await handoffStats(db)).repeated,1);
await db.prepare("UPDATE users SET plan='free'").run();
await save("300 euros");
assert.equal((await projectFacts(db,"owner",thread.id))[0].proposed,null);
assert.equal((await exportThreads(db,"owner"))[0].project_facts[0].value,"200 euros");
console.log("Project handoff integration checks passed.");
