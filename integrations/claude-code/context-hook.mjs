#!/usr/bin/env node
// Claude Code hooks for Context work threads. One script, three events:
//
//   SessionStart  Reminds Claude that ongoing work lives in Context threads. After a compaction
//                 (source "compact"), asks it to save a checkpoint from the fresh summary.
//   PreCompact    Its output becomes instructions for the compaction summary: keep the thread id,
//                 decisions, exact errors and next steps, so the checkpoint after it loses nothing.
//   Stop          After a lot of work with no checkpoint, asks Claude once to save one before
//                 finishing. CONTEXT_CHECKPOINT_EVERY sets how many tool calls count as a lot
//                 (default 40); 0 turns this off.
//
// Nothing here talks to the network or needs an API key: Claude saves checkpoints through the
// Context MCP server it's already connected to. See README.md next to this file.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const EVERY = Number(process.env.CONTEXT_CHECKPOINT_EVERY ?? 40);
// Any MCP server name: mcp__context__checkpoint, mcp__claude_ai_Context__checkpoint, ...
const CHECKPOINT_TOOL = /^mcp__.+__checkpoint$/;

const input = (() => {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
})();

const event = input.hook_event_name ?? process.argv[2];

if (event === "SessionStart") sessionStart();
else if (event === "PreCompact") preCompact();
else if (event === "Stop") stop();

function sessionStart() {
  if (input.source === "compact") {
    console.log(
      "The conversation was just compacted. Before carrying on, save a Context checkpoint for the work in progress with Context's checkpoint tool, from the summary above: reuse its thread id if the summary names one, and include its decisions, exact errors and next steps. Then continue the task."
    );
    return;
  }
  console.log(
    "The user keeps ongoing work in Context threads, shared with their other AI apps and devices. If their request continues earlier work (\"continue…\", \"where was I…\", work done in another app), call Context's resume tool with a few words of its title before starting. When they ask to checkpoint or save progress, or say they'll continue elsewhere, save a checkpoint with Context's checkpoint tool."
  );
}

function preCompact() {
  console.log(
    "For Context: if a Context thread id appeared in this conversation, state it in the summary. Keep, word for word, exact error messages, commands and the user's own wording of requirements. Keep every decision with its reason and the options rejected, open questions, and the concrete next steps. Right after compaction, a checkpoint is saved to Context from this summary, so anything left out is lost for the user's other apps."
  );
}

function stop() {
  if (!EVERY || input.stop_hook_active || !input.transcript_path) return;
  const calls = toolCallsSinceCheckpoint(input.transcript_path);
  if (calls === null || calls < EVERY) return;

  // Ask once per stretch of work: remember the count we asked at, per session.
  const dir = join(tmpdir(), "context-hook");
  const mark = join(dir, `${String(input.session_id ?? "unknown").replace(/[^\w-]/g, "")}.json`);
  let askedAt = -1;
  try {
    askedAt = JSON.parse(readFileSync(mark, "utf8")).askedAt;
  } catch {}
  // A smaller count than last time means a checkpoint happened since, so the mark no longer applies.
  if (askedAt >= 0 && calls >= askedAt && calls - askedAt < EVERY) return;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(mark, JSON.stringify({ askedAt: calls }));
  } catch {}

  console.log(
    JSON.stringify({
      decision: "block",
      reason: `There has been substantial work (${calls} tool calls) since the last Context checkpoint. Save one now with Context's checkpoint tool so the user can continue in another app: reuse this conversation's thread id if there is one, and send only what's new or changed. If Context's tools aren't available, or this work isn't worth keeping, skip it. Then finish your reply.`
    })
  );
}

/** Tool calls in the transcript after the last checkpoint call; null if it can't be read. */
function toolCallsSinceCheckpoint(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  let calls = 0;
  for (const line of text.split("\n")) {
    if (!line.includes('"tool_use"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type !== "tool_use") continue;
      calls = CHECKPOINT_TOOL.test(block.name ?? "") ? 0 : calls + 1;
    }
  }
  return calls;
}
