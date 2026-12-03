---
name: checkpoint
description: Save where the current work stands to Context, so the user can continue it in another AI app or on another device (ChatGPT on their phone, Claude, Cursor, Codex). Use when the user types /checkpoint, says "checkpoint", "save progress", "save where we are", or says they'll continue elsewhere or later. Needs the Context MCP server connected (its checkpoint, resume and list_threads tools).
---

# Checkpoint to Context

Save a checkpoint with Context's `checkpoint` tool, written for an assistant that has never seen this conversation and may be running on a phone with no access to this machine. If the Context tools aren't available, say so and stop: the user connects Context at https://keepyourcontext.com/connect.

Arguments: `/checkpoint` saves progress; `/checkpoint done` also marks the thread finished; any other text is a hint for the thread title or what to stress.

## 1. Pick the thread

- If a thread id was used or shown earlier in this conversation (a checkpoint result, resume, or a compaction summary), add to it with `thread_id`.
- Otherwise call `list_threads` and reuse an active thread that is clearly this same work.
- Otherwise start one with a short `title` naming the work, not the session: "Grok import for Context", not "Monday's session". In a repository, lead with the project name.

## 2. Gather facts from the machine

In a git repository, run these and put what matters in `artifacts`:

```bash
git rev-parse --show-toplevel; git branch --show-current; git log -1 --format='%h %s'
git status --short | head -20
gh pr view --json url,state -q '.url + " (" + .state + ")"' 2>/dev/null
```

Record the repo and branch, the last commit, whether there are uncommitted changes and in which files, and any PR, doc or issue URLs. The next assistant may not be able to open them, so describe what each one is.

## 3. Write the checkpoint

- `state`: where things stand now, concretely: what's done, what's in progress, what was just tried and what happened. Not a history of the session.
- `decisions`: each decision with why, and the options rejected. This is what summaries lose most often.
- `open_questions`: what's unresolved, so the next assistant asks instead of assuming.
- `next_steps`: concrete and in order.
- `verbatim`: exact strings that must survive word for word, each with a short label. Examples: an error message, a failing command, a key snippet of code, the user's own wording of a requirement.
- `artifacts`: from step 2, plus descriptions of any images or screenshots that came up.
- `goal`: on a thread's first checkpoint, or when the goal has changed.
- `status: "done"`: only for `/checkpoint done`, or when the user says the work is finished.

When adding to an existing thread, send only what's new or changed. Context keeps earlier decisions, verbatim strings and artifacts, and carries goal, next steps and open questions over until a checkpoint replaces them.

Never include passwords, API keys, tokens, `.env` contents or health details. Redact them from errors and commands before putting them in `verbatim`.

## 4. Confirm

Reply in one or two lines: the thread title and id, and that any of the user's AI apps can pick it up by asking to continue it.
