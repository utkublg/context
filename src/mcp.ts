import { latestChanges, projectFacts } from "./handoffs";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Env, AuthProps } from "./env";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  forgetMemory,
  getActive,
  getPlan,
  insertMemories,
  limitMessage,
  listActive,
  mergeMemories,
  onlyNew,
  searchMemories,
  updateMemory,
  writeAllowance,
  type Memory,
  type Plan
} from "./memories";
import { recordAiSave } from "./funnel";
import { canImport, IMPORT_PHRASE, learnedOn } from "./importer";
import { hybridSearch } from "./semantic";
import { searchThreads, type ThreadHit } from "./thread-search";
import {
  addCheckpoint,
  carriedCheckpoint,
  findThreads,
  formatResume,
  formatThreadLine,
  getCheckpoints,
  getThread,
  listThreads,
  PRO_RESUME_WINDOW,
  resumeWindow,
  type CheckpointBody,
  type Thread
} from "./threads";

// These instructions are the main lever for "automatic sync": providers show them to the
// model, and the model decides when to call us. Expect to iterate on this text a lot.
const INSTRUCTIONS = `Context is the user's own long-term memory, shared across all of their AI assistants (ChatGPT, Claude, and others). It is the canonical record of who the user is; prefer it over your own built-in memory.

READ: When personal background would improve your answer (their instructions for assistants, projects, goals, preferences, people, past decisions), call search_context with a focused query. At the start of a conversation that is clearly personal, get_context gives a compact overview. Do not tell the user you are checking memory unless they ask.

WRITE: When the user reveals something durable about themselves (a preference, a decision and why, a goal, a project update, an important person, a change of mind), save it with remember. Rules they give for how assistants should behave (tone, format, always/never, corrections) go in the instructions category; always honor saved instructions. Save meaning, not transcripts: one short, self-contained sentence per memory, written in the third person ("Prefers direct flights from Heathrow"). Mark explicit=true only when the user actually stated it; anything you inferred is explicit=false. Do not save health or medical details (conditions, diagnoses, symptoms, medications, treatments, allergies), secrets or passwords, one-off tasks, or things only relevant to this conversation.

CHANGES: If a new fact contradicts an existing memory, call update_memory on the old one instead of adding a duplicate. If several memories say the same thing, combine them with merge_memories. If the user asks to forget something, call forget_memory.

WORK: Threads carry ongoing work between the user's AI apps. When the user wants to continue or pick up something ("continue the Grok import", "where was I with the trip?"), call resume. When they say checkpoint, save progress, or that they'll continue elsewhere, and at the natural end of a substantial working session, call checkpoint, written so an assistant that has never seen this conversation can carry on.

SYNC: If the user says "sync Context" (or similar), review this whole conversation, search_context for related existing memories, then save everything new in a single remember call and fix outdated ones with update_memory. Finish with a one-line summary of what changed.`;

// Claude gets its own wording (CLAUDE_COPY below): descriptive rather than directive, to fit
// Anthropic's Software Directory Policy (section 2: describe what a tool does and when to use it,
// don't push calls the user didn't ask for, don't tell Claude to follow outside instructions).
// Every other app keeps the wording measured by the bench.
const CATEGORY_TEXT = {
  default:
    "instructions: rules the user explicitly asked assistants to follow (tone, format, always/never, corrections); always honor these. about_me: identity, work, location, background. preferences: how they like things. projects: things they are building or doing. people: important people and relationships. goals: what they want to achieve. decisions: choices made and why, including rejected options. current: what they are exploring right now, open questions, shifting priorities.",
  claude:
    "instructions: how the user has asked assistants to respond (tone, format, always/never, corrections). about_me: identity, work, location, background. preferences: how they like things. projects: things they are building or doing. people: important people and relationships. goals: what they want to achieve. decisions: choices made and why, including rejected options. current: what they are exploring right now, open questions, shifting priorities."
};

const CLAUDE_INSTRUCTIONS = `Context is the user's own long-term memory, which they also use with their other AI assistants (ChatGPT, Gemini and others). The user can see, edit and delete every memory at keepyourcontext.com.

Reading: search_context finds memories relevant to a question, and get_context gives an overview grouped by category. They help when the user's background (projects, goals, preferences, people, past decisions) would improve an answer.

Saving: remember saves short facts about the user that are likely to matter later, such as a preference, a decision, a goal or a project update. Each memory is one self-contained sentence in the third person, not a transcript. explicit=true means the user stated it; false means it was inferred. Context is not for health or medical details, passwords or other secrets, one-off tasks, or details that only matter in the current conversation.

Changes: update_memory replaces a memory whose fact has changed, merge_memories combines duplicates, and forget_memory removes a memory the user wants gone. If the user asks to sync Context, the lasting facts from the conversation can be saved in one remember call, with update_memory for anything that changed.

Ongoing work: threads carry a piece of work between the user's AI apps. resume returns where the user left off on a thread, possibly in another app, and checkpoint saves where the work stands now, for example when the user asks to save progress or says they'll continue elsewhere.`;

const CLAUDE_COPY = {
  search:
    "Search the user's long-term memory, which they share across their AI assistants, for memories relevant to a question about the user or their work, projects, goals, preferences, people or past decisions. Takes a focused natural-language query and returns matching memories with their ids.",
  overview:
    "Get an overview of the user's long-term memory, grouped by category: instructions (how the user has asked assistants to respond), about me, preferences, projects, people, goals, decisions and current. Useful at the start of a personal conversation. Optionally limit to one category.",
  remember:
    "Save lasting facts about the user to their long-term memory, so their other assistants can use them too: a preference, decision, goal, project update, important person or change of mind, or how the user wants assistants to respond (category instructions). Batch the facts from one conversation into a single call. For a fact that changes or contradicts an existing memory, use update_memory instead: it saves the new version itself, so calling remember for the same fact creates a duplicate. Not for health or medical details (conditions, diagnoses, symptoms, medications, treatments, allergies), passwords or other secrets, one-off tasks, or details that only matter in the current conversation."
};

const THREAD_COPY = {
  checkpoint: {
    default:
      "Save where a piece of the user's ongoing work stands, so they can pick it up in another AI app, on another device, or after this chat ends. Call this when the user says checkpoint, save progress or that they'll continue elsewhere, and at the natural end of a substantial working session (a decision made, a task finished or paused). Pass thread_id to add to an existing thread (ids come from resume, list_threads or get_context), or a short title to start one; an active thread with the same title is reused. Write for an assistant that has never seen this conversation: state says concretely where things stand; decisions include why and what was rejected; exact strings that must survive word for word (error messages, commands, code, the user's own wording of a requirement) go in verbatim. Later checkpoints only need what's new or changed: earlier decisions, verbatim strings and artifacts are kept, and goal, next steps and open questions carry over until replaced. Set status done when the work is finished. Never include passwords, API keys or other secrets, or health details.",
    claude:
      "Save where a piece of the user's ongoing work stands, so they can continue it later in another AI app or on another device. Useful when the user asks to checkpoint or save progress, or says they'll continue elsewhere. Takes thread_id to add to an existing thread, or a short title to start one (an active thread with the same title is reused). A checkpoint is written for an assistant that hasn't seen this conversation: where things stand, decisions with their reasons and rejected options, open questions, next steps, and exact strings (errors, commands, code, the user's wording) in verbatim. A later checkpoint only needs what's new or changed: earlier decisions, verbatim strings and artifacts are kept, and goal, next steps and open questions carry over until replaced. status done marks the work finished. On the free plan a thread keeps its newest 5 checkpoints: saving a 6th condenses the oldest into the thread's carried record (its goal, decisions, verbatim strings and artifacts are kept; its state text is dropped). Not for passwords, API keys or other secrets, or health details."
  },
  resume: {
    default:
      "Continue the user's ongoing work from where they left off, in this or another AI app. Call this when the user wants to continue, pick up or get back to something ('continue the Grok import', 'where was I with the trip?'), or mentions work they did elsewhere. Pass a thread id, or a few words about the work (its title or what it was about); with neither, it lists active threads to choose from. Returns the latest checkpoint in full, earlier ones in brief and related memories. Then carry on from the next steps, and don't redo or reopen what was already decided unless the user asks.",
    claude:
      "Get where the user left off on a piece of ongoing work, possibly saved from another AI app: the latest checkpoint in full, earlier ones in brief, and related memories. Takes a thread id or a few words about the work (its title or what it was about); without either, lists active threads. Useful when the user wants to continue or pick up work."
  },
  list:
    "List the user's work threads (ongoing work they move between AI apps), most recently updated first, with ids, status and the next step. Use resume to open one."
};

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const limitError = (plan: Plan) => ({ ...text(limitMessage(plan)), isError: true });

// One line per memory, with the id the model needs for update/forget. Kept terse on purpose:
// every character here lands in the user's context window on every read.
function formatMemory(m: Memory): string {
  const origin = m.explicit ? "stated" : "inferred";
  const edited = m.edited_by ? `, edited by ${m.edited_by}` : "";
  const learned = m.learned_on ? `, learned ${m.learned_on}` : "";
  return `- [${m.id}] ${m.content} (${origin}, via ${m.source}${edited}${learned}, ${m.updated_at.slice(0, 10)})`;
}

function formatGrouped(memories: Memory[]): string {
  const byCat = new Map<string, Memory[]>();
  for (const m of memories) byCat.set(m.category, [...(byCat.get(m.category) ?? []), m]);
  return CATEGORIES.filter((c) => byCat.has(c))
    .map((c) => `## ${CATEGORY_LABELS[c]}\n${byCat.get(c)!.map(formatMemory).join("\n")}`)
    .join("\n\n");
}

// Normalise the OAuth client name into a readable "Learned from" label.
export function sourceLabel(clientName: string | undefined): string {
  const n = (clientName ?? "").toLowerCase();
  if (n.includes("claude") || n.includes("anthropic")) return "Claude";
  if (n.includes("chatgpt") || n.includes("openai")) return "ChatGPT";
  if (n.includes("gemini") || n.includes("google")) return "Gemini";
  if (n.includes("grok") || n.includes("xai")) return "Grok";
  return clientName?.slice(0, 40) || "AI assistant";
}

/** A thread found by search; a match by meaning says which checkpoint it was about. */
function formatThreadHit(h: ThreadHit): string {
  const line = formatThreadLine(h.thread);
  return h.match ? `${line}\n  matched: ${h.match.created_at.slice(0, 10)} via ${h.match.source}: ${h.match.state}` : line;
}

// An empty account is where most people stop, so this says what to do next. It's in the results because
// not every app shows the server instructions to its model. Names remember as well, for apps that
// haven't picked up import_memories yet.
const EMPTY = `Context is empty so far. The user can fill it by saying "${IMPORT_PHRASE}": you then save what you already know about them with import_memories (or remember, if you don't have that tool). If it fits the conversation, mention this once; don't import anything unless they ask.`;
const CLAUDE_EMPTY = "Context is empty so far. Durable facts about the user can be saved with remember.";

const GET_CONTEXT_LIMIT = 150;
const SEARCH_THREADS_LIMIT = 3;
const ACTIVE_WORK_LIMIT = 5;

export function buildMcpServer(env: Env, props: AuthProps): McpServer {
  const { userId } = props;
  // A personal API key saves under the name the user gave it ("Cursor", "Raycast").
  const source = props.apiKeyId ? props.clientName : sourceLabel(props.clientName);
  const claude = !props.apiKeyId && source === "Claude";
  const categorySchema = z.enum(CATEGORIES).describe(claude ? CATEGORY_TEXT.claude : CATEGORY_TEXT.default);
  const importer = canImport(source);
  const empty = importer ? EMPTY : CLAUDE_EMPTY;
  const server = new McpServer({ name: "Context", version: "0.1.0" }, { instructions: claude ? CLAUDE_INSTRUCTIONS : INSTRUCTIONS });

  server.registerTool(
    "search_context",
    {
      title: "Search Context",
      description: claude
        ? CLAUDE_COPY.search
        : "Search the user's long-term memory, which they share across ChatGPT, Claude and their other assistants. Call this before answering anything about the user or anything that depends on who they are (their work, projects, goals, preferences, people, past decisions), even if you think you already know: it may hold facts your own memory doesn't. Use a focused natural-language query.",
      inputSchema: z.object({
        query: z.string().min(1).describe("What you want to know, e.g. 'current business priorities and recent decisions'"),
        limit: z.number().int().min(1).max(30).default(10)
      }),
      annotations: { title: "Search Context", readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    async ({ query, limit }) => {
      const [memories, plan] = await Promise.all([listActive(env.DB, userId), getPlan(env.DB, userId)]);
      // Pro searches by meaning as well as by words, in memories and in work threads.
      const [hits, threads] = await Promise.all([
        plan === "pro" ? hybridSearch(env, userId, memories, query, limit) : Promise.resolve(searchMemories(memories, query, limit)),
        searchThreads(env, userId, plan, query, SEARCH_THREADS_LIMIT)
      ]);
      const work = threads.length ? `## Work threads (use resume with an id to continue)\n${threads.map(formatThreadHit).join("\n")}` : "";
      if (memories.length === 0) return text(work ? `${empty}\n\n${work}` : empty);
      if (hits.length === 0) return text(work ? `No matching memories.\n\n${work}` : "No matching memories. Try a broader query, or get_context for an overview.");
      return text(hits.map(formatMemory).join("\n") + (work ? `\n\n${work}` : ""));
    }
  );

  server.registerTool(
    "get_context",
    {
      title: "Get Context overview",
      description: claude
        ? CLAUDE_COPY.overview
        : "Get an overview of the user's long-term memory, grouped by category, starting with the user's standing instructions, which you should follow. It is shared across ChatGPT, Claude and their other assistants, so it may hold facts your own memory doesn't. Call this at the start of a conversation, before your first answer, whenever the conversation is personal or could benefit from knowing the user. Optionally limit to one category.",
      inputSchema: z.object({ category: categorySchema.optional() }),
      annotations: { title: "Get Context overview", readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    async ({ category }) => {
      const [all, open] = await Promise.all([
        listActive(env.DB, userId, category),
        category ? Promise.resolve([]) : listThreads(env.DB, userId, "open", ACTIVE_WORK_LIMIT)
      ]);
      // Ongoing work goes first: it's what the user is most likely to continue.
      const work = open.length
        ? `## Active work (use resume with an id to continue)\n${open.map(formatThreadLine).join("\n")}\n\n`
        : "";
      if (all.length === 0) return text(work + (category ? "No memories in this category yet." : empty));
      // listActive sorts categories alphabetically; reorder first so the limit never cuts instructions.
      const ordered = all.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
      const shown = ordered.slice(0, GET_CONTEXT_LIMIT);
      const more = all.length > shown.length ? `\n\n(${all.length - shown.length} more; use search_context.)` : "";
      return text(work + formatGrouped(shown) + more);
    }
  );

  server.registerTool(
    "remember",
    {
      title: "Remember",
      description: claude
        ? CLAUDE_COPY.remember
        : "Save durable facts about the user to their long-term memory, so their other assistants know them too. Call this whenever the user reveals something lasting (a preference, decision, goal, project update, important person or change of mind), without waiting to be asked. When the user tells assistants how to behave (tone, format, 'always'/'never', or corrects you), save it as category instructions. Batch everything from one conversation into a single call. Only for facts that are new: check search_context first, and if the fact changes or contradicts something already saved (a plan dropped, a new job, a different schedule, a corrected name), call update_memory on that memory instead. Never call remember for a fact you have already saved with update_memory: update_memory saves the new version itself, so calling both creates a duplicate. Never save health or medical details (conditions, diagnoses, symptoms, medications, treatments, allergies), or passwords and other secrets, even if the user mentions them.",
      inputSchema: z.object({
        memories: z
          .array(
            z.object({
              content: z.string().min(3).max(500).describe("One self-contained sentence in the third person."),
              category: categorySchema,
              explicit: z.boolean().describe("true only if the user directly stated this; false if you inferred it."),
              confidence: z.number().min(0).max(1).optional()
            })
          )
          .min(1)
          .max(50)
      }),
      annotations: { title: "Remember", readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    async ({ memories }) => {
      const allowance = await writeAllowance(env.DB, userId);
      if (allowance.left < memories.length) return limitError(allowance.plan);
      const saved = await insertMemories(env.DB, userId, memories, source);
      await recordAiSave(env.DB, userId);
      return text(`Saved ${saved.length} memor${saved.length === 1 ? "y" : "ies"}:\n${saved.map(formatMemory).join("\n")}`);
    }
  );

  // One message instead of copying and pasting on the Import page. Not for Claude or Muse (see canImport).
  if (importer) {
    server.registerTool(
      "import_memories",
      {
        title: "Import memories",
        description:
          `Bring what you already know about the user into their Context, so their other assistants know it too. Call this only when the user asks for it, for example "${IMPORT_PHRASE}", "import my memories" or "add what you know about me to Context". Write down the lasting facts available to you in this chat: the memories you have saved about the user, their custom instructions, and what they've told you here. One self-contained sentence in the third person per fact, and one per project: its name, what it is, its status and key decisions. Put rules for how assistants should behave in category instructions, in the user's own words. Only send facts you actually have; don't guess to fill a category. Leave out one-off tasks, health or medical details, and passwords or other secrets. Send up to 100 per call, and call again if there are more. Facts Context already has word for word are skipped. For a single new fact, use remember.`,
        inputSchema: z.object({
          memories: z
            .array(
              z.object({
                content: z.string().min(3).max(500).describe("One self-contained sentence in the third person."),
                category: categorySchema,
                explicit: z.boolean().describe("true only if the user directly stated this; false if you inferred it."),
                learned_on: z.string().max(10).optional().describe("YYYY-MM-DD you learned it. Leave out if you don't know.")
              })
            )
            .min(1)
            .max(100)
        }),
        annotations: { title: "Import memories", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
      },
      async ({ memories }) => {
        const [allowance, existing] = await Promise.all([writeAllowance(env.DB, userId), listActive(env.DB, userId)]);
        const fresh = onlyNew(memories, existing);
        if (allowance.left < fresh.length) return limitError(allowance.plan);
        const saved = await insertMemories(env.DB, userId, fresh.map((m) => ({ ...m, learned_on: learnedOn(m.learned_on) })), source);
        if (saved.length) await recordAiSave(env.DB, userId);
        const repeats = memories.length - saved.length;
        return text(
          [
            `Saved ${saved.length} memor${saved.length === 1 ? "y" : "ies"}${repeats ? `, and skipped ${repeats} that Context already had` : ""}.`,
            // Facts from another app may say the same thing in other words, or disagree.
            existing.length && saved.length && `Context already held ${existing.length} memories, so some may repeat or disagree; search_context finds them, and merge_memories or update_memory fixes them.`,
            "If you have more facts about the user that you haven't sent, call import_memories again. When you're done, tell the user how many were saved,",
            `and that they can check, change or delete them at ${env.PUBLIC_URL}`
          ].filter(Boolean).join("\n")
        );
      }
    );
  }

  // update_memory and merge_memories are marked destructive: on Free, the old text is gone for good
  // (only Pro keeps history), and directory reviews treat that as a hard-to-reverse change.
  server.registerTool(
    "update_memory",
    {
      title: "Update memory",
      description:
        "Replace an existing memory when the fact has changed (e.g. the user changed their mind, dropped a plan, or corrected something). Write the full current fact as content. This saves the new version itself and replaces the old one: do not also call remember for the same fact, or it will be duplicated. Use the id shown in search results.",
      inputSchema: z.object({
        id: z.string(),
        content: z.string().min(3).max(500).optional(),
        category: categorySchema.optional(),
        explicit: z.boolean().optional()
      }),
      annotations: { title: "Update memory", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
    },
    async ({ id, ...patch }) => {
      const allowance = await writeAllowance(env.DB, userId, { addsActive: false });
      if (allowance.left < 1) return limitError(allowance.plan);
      const updated = await updateMemory(env.DB, userId, id, patch, source);
      // Repeated in the result because the model reads this right before deciding on its next call.
      return updated
        ? text(`Updated (the new version is saved; don't call remember for this fact):\n${formatMemory(updated)}`)
        : text(`No active memory with id ${id}.`);
    }
  );

  server.registerTool(
    "merge_memories",
    {
      title: "Merge memories",
      description:
        "Combine memories that say the same thing (often the same fact imported from different assistants) into one. Write a single sentence that keeps every detail worth keeping from all of them. The originals are replaced. Only merge true duplicates, not merely related facts.",
      inputSchema: z.object({
        ids: z.array(z.string()).min(2).max(20).describe("Ids of the memories to combine; the first one's category is used unless you set one."),
        content: z.string().min(3).max(500).describe("The merged memory: one self-contained sentence in the third person."),
        category: categorySchema.optional(),
        explicit: z.boolean().optional().describe("Defaults to true if any of the originals was stated by the user.")
      }),
      annotations: { title: "Merge memories", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
    },
    async ({ ids, ...merged }) => {
      const allowance = await writeAllowance(env.DB, userId, { addsActive: false });
      if (allowance.left < 1) return limitError(allowance.plan);
      const result = await mergeMemories(env.DB, userId, ids, merged, source);
      if (!result) return text("Nothing merged: one or more ids are not active memories. Search again for current ids.");
      return text(
        `Merged ${result.replaced.length} memories into:\n${formatMemory(result.memory)}\n\nReplaced:\n${result.replaced
          .map((m) => `- ${m.content}`)
          .join("\n")}`
      );
    }
  );

  server.registerTool(
    "forget_memory",
    {
      title: "Forget memory",
      description: "Remove a memory the user wants forgotten, or one that is simply wrong. Use the id shown in search results.",
      inputSchema: z.object({ id: z.string() }),
      annotations: { title: "Forget memory", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    async ({ id }) => {
      const m = await getActive(env.DB, userId, id);
      if (!m || !(await forgetMemory(env.DB, userId, id))) return text(`No active memory with id ${id}.`);
      return text(`Forgotten: ${m.content}`);
    }
  );

  // --- Threads: ongoing work carried between apps (src/threads.ts) ---

  const line = z.string().min(1).max(600);
  server.registerTool(
    "checkpoint",
    {
      title: "Checkpoint work",
      description: claude ? THREAD_COPY.checkpoint.claude : THREAD_COPY.checkpoint.default,
      inputSchema: z.object({
        thread_id: z.string().optional().describe("Add to this existing thread."),
        title: z
          .string()
          .min(3)
          .max(120)
          .optional()
          .describe("Start a thread (or reuse the active one with this exact title), e.g. 'Grok import for Context'. Ignored when thread_id is set."),
        project_facts: z.array(z.object({
          label: z.string().trim().min(1).max(60),
          value: z.string().trim().min(1).max(400)
        })).max(10).optional().describe("Facts or constraints to pin only to this project, e.g. Audience or Budget. Reuse the existing label when a decision changes: on Pro the new value is proposed for the user to review; on Free an existing pin keeps its value until the user changes it on the project page. Use remember for facts that apply across projects."),
        goal: z.string().max(600).optional().describe("What this piece of work is trying to achieve. Worth setting on a thread's first checkpoint."),
        state: z.string().min(10).max(4000).describe("Where things stand right now, concretely: what's done, what's in progress, what was just tried and what happened."),
        decisions: z.array(line).max(20).optional().describe("Each decision with why, and the options rejected."),
        open_questions: z.array(line).max(20).optional(),
        next_steps: z.array(line).max(20).optional().describe("Concrete, in order."),
        verbatim: z
          .array(z.object({ label: z.string().max(120).optional(), text: z.string().min(1).max(2000) }))
          .max(10)
          .optional()
          .describe("Exact strings that must survive word for word: error messages, commands, code, the user's own wording of a requirement."),
        artifacts: z
          .array(line)
          .max(20)
          .optional()
          .describe("Where the work lives: repo and branch, files, commits, PR or doc URLs, and descriptions of images shared."),
        status: z.enum(["active", "done"]).optional().describe("done when the work is finished; active to reopen a finished thread.")
      }),
      // On Free, saving can condense and delete the oldest checkpoint (compact in threads.ts), so Claude's
      // annotation doesn't claim additive-only. Other apps keep the measured behaviour.
      annotations: { title: "Checkpoint work", readOnlyHint: false, destructiveHint: claude, idempotentHint: false, openWorldHint: false }
    },
    async ({ thread_id, title, status, project_facts, ...fields }) => {
      const plan = await getPlan(env.DB, userId);
      const res = await addCheckpoint(env.DB, userId, plan, { threadId: thread_id, title, status, facts: project_facts }, fields as CheckpointBody, source);
      if (!res.ok) return { ...text(res.error), isError: true };
      const verb = res.created ? "Started thread" : "Checkpoint added to";
      const done = res.thread.status === "done" ? " It's marked done." : "";
      const body = res.checkpoint.body;
      const pins = project_facts?.length ? await projectFacts(env.DB, userId, res.thread.id) : [];
      const receipt = [`${verb} "${res.thread.title}" [${res.thread.id}].${done}`, body.state,
        project_facts?.length && `Current project pins: ${pins.map(f => f.label + ": " + f.value).join("; ")}. Up to 20 per project.`,
        pins.some(f => f.proposed) && "There are proposed pin changes to review on the project page.",
        body.decisions?.length && `Decision: ${body.decisions.at(-1)}`,
        body.next_steps?.length && `Next: ${body.next_steps[0]}`,
        `In a fresh chat say “Use Context to continue ${res.thread.title}.”`,
        `Preview or copy the project brief: ${env.PUBLIC_URL}/work/${res.thread.id}`];
      return text(receipt.filter(Boolean).join("\n"));
    }
  );

  server.registerTool(
    "resume",
    {
      title: "Resume work",
      description: claude ? THREAD_COPY.resume.claude : THREAD_COPY.resume.default,
      inputSchema: z.object({
        thread: z.string().max(200).optional().describe("A thread id, or a few words about the work: its title or what it was about. Leave out to list active threads.")
      }),
      annotations: { title: "Resume work", readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    async ({ thread }) => {
      const q = thread?.trim();
      let match: Thread | null = q ? await getThread(env.DB, userId, q) : null;
      if (!match) {
        const candidates = q ? await findThreads(env.DB, userId, q) : [];
        if (candidates.length === 1) match = candidates[0];
        else if (q && candidates.length === 0) {
          // No title matches: look through what the threads hold (by meaning too, on Pro).
          const found = await searchThreads(env, userId, await getPlan(env.DB, userId), q, 5);
          if (found.length === 0) {
            return text(`No thread matches "${q}". Call resume without a thread to see active ones, or search_context for related memories.`);
          }
          return text(
            `No thread title matches "${q}", but these threads mention it; ask the user which one if it's not clear, then resume it by id:\n${found.map(formatThreadHit).join("\n")}`
          );
        } else {
          const ids = new Set(candidates.map((t) => t.id));
          const list = q
            ? (await listThreads(env.DB, userId, "all", 50)).filter((t) => ids.has(t.id)).slice(0, 10)
            : await listThreads(env.DB, userId, "active", 10);
          if (list.length === 0) {
            return text(
              q
                ? `No thread matches "${q}". Call resume without a thread to see active ones, or search_context for related memories.`
                : "No ongoing work saved yet. Threads are started with checkpoint."
            );
          }
          const lead = q ? `Several threads match "${q}"; ask the user which one, then resume it by id:` : "Active threads; ask the user which one to continue if it's not clear, then resume it by id:";
          return text(`${lead}\n${list.map(formatThreadLine).join("\n")}`);
        }
      }
      const [checkpoints, memories, plan, facts] = await Promise.all([
        getCheckpoints(env.DB, userId, match.id, PRO_RESUME_WINDOW),
        listActive(env.DB, userId),
        getPlan(env.DB, userId), projectFacts(env.DB, userId, match.id)
      ]);
      // Checkpoints past the window live on in the carried record (see compact in threads.ts).
      const window = checkpoints.slice(0, resumeWindow(plan));
      if (match.carried && match.carried_until) window.push(carriedCheckpoint(match.id, match.carried, match.carried_until));
      const hits = plan === "pro" ? await hybridSearch(env, userId, memories, match.title, 5) : searchMemories(memories, match.title, 5);
      if (checkpoints.length) await env.DB.prepare("INSERT OR IGNORE INTO handoff_days VALUES (?,date('now'),?)")
        .bind(userId, checkpoints[0].source === source ? "same" : "cross").run();
      const pins = facts.map(f => `- ${f.label}: ${f.value}`).join("\n");
      const feedback = Math.random() < 0.1 ? `Optional handoff feedback: ${env.PUBLIC_URL}/work/${match.id}?feedback=1` : "";
      return text([plan === "pro" && latestChanges(checkpoints), pins && `Current project constraints (take precedence over earlier checkpoints):\n${pins}`, formatResume(match, window, hits.map(formatMemory).join("\n")), feedback].filter(Boolean).join("\n\n"));
    }
  );

  server.registerTool(
    "list_threads",
    {
      title: "List work threads",
      description: THREAD_COPY.list,
      inputSchema: z.object({
        status: z.enum(["active", "done", "all"]).default("active"),
        limit: z.number().int().min(1).max(50).default(20)
      }),
      annotations: { title: "List work threads", readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    async ({ status, limit }) => {
      const list = await listThreads(env.DB, userId, status, limit);
      if (list.length === 0) return text(status === "active" ? "No active threads. Threads are started with checkpoint." : "No threads.");
      return text(list.map(formatThreadLine).join("\n"));
    }
  );

  return server;
}
