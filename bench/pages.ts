// Run with npm run test:pages. Dates and pending suggestions on the signed-in pages, against an in-memory database.
import assert from "node:assert/strict";
import { pendingSuggestions } from "../src/cleanup";
import { listActive, type Memory } from "../src/memories";
import { memoryCard } from "../src/views";
import { createTestDb } from "./d1";

const db = createTestDb();
for (const id of ["owner", "other"]) await db.prepare("INSERT INTO users(id,google_sub,email) VALUES(?,?,?)").bind(id, id, id).run();
const add = (id: string, user = "owner", status = "active") =>
  db.prepare("INSERT INTO memories(id,user_id,content,category,source,explicit,confidence,status) VALUES(?,?,?,'goals','Claude',1,0.9,?)").bind(id, user, `Fact ${id}`, status).run();
const suggest = (id: string, kind: string, ids: string[], status = "pending") =>
  db.prepare("INSERT INTO cleanup_suggestions(id,user_id,kind,memory_ids,reason,status,created_at) VALUES(?,'owner',?,?,'Why',?,?)").bind(id, kind, JSON.stringify(ids), status, `2026-01-0${id.length}`).run();
const ids = async (which?: "conflicts" | "all") => (await pendingSuggestions(db, "owner", which)).map((s) => s.id);

for (const id of ["a", "b", "c", "d"]) await add(id);
await add("old", "owner", "forgotten");
await add("theirs", "other");
assert.deepEqual(await ids("all"), []);

await suggest("s", "merge", ["b", "a"]);
await suggest("ss", "forget", ["c"]);
await suggest("sss", "conflict", ["a", "d"]);
await suggest("handled", "merge", ["a", "b"], "dismissed");
await suggest("stale", "merge", ["a", "old"]);
await suggest("gone", "forget", ["missing"]);
await suggest("foreign", "merge", ["a", "theirs"]);
assert.deepEqual(await ids("all"), ["sss", "ss", "s"]);
assert.deepEqual(await ids("conflicts"), ["sss"]);
assert.deepEqual(await ids(), ["ss", "s"]);

// Each suggestion carries its memories whole, in its own order.
const active = await listActive(db, "owner");
const merge = (await pendingSuggestions(db, "owner")).find((s) => s.id === "s")!;
assert.deepEqual(merge.memories, ["b", "a"].map((id) => active.find((m) => m.id === id)));

// Dates read as toLocaleDateString writes them, invalid ones included.
const dates = ["2026-12-25T10:00:00.000Z", "2024-02-29T23:59:59.999Z", "2026-03-29T01:30:00.000Z", "2026-02-30", "2026-07-04", "", "not a date", "2026-13-45"];
for (const updated_at of dates) {
  const expected = new Date(updated_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  assert.ok(String(memoryCard({ ...active[0], updated_at } as Memory)).includes(`<span>${expected}</span>`), `${updated_at}: ${expected}`);
}
console.log("Page checks passed.");
