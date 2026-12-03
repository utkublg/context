# Context for Claude Code: checkpoints and hooks

These make Claude Code save and resume [Context work threads](../../README.md) without you
having to remember to. Connect Context to Claude Code first:

```bash
claude mcp add --transport http context https://keepyourcontext.com/mcp
```

## The `/checkpoint` skill

[`../skills/checkpoint/SKILL.md`](../skills/checkpoint/SKILL.md) is a portable skill: type
`/checkpoint` (or `/checkpoint done`) and the agent saves where the work stands, including the
repo, branch, last commit and PR. Install it for Claude Code (and Codex, which reads `~/.agents/skills`):

```bash
mkdir -p ~/.agents/skills ~/.claude/skills
cp -r integrations/skills/checkpoint ~/.agents/skills/
ln -s ~/.agents/skills/checkpoint ~/.claude/skills/checkpoint
```

## Hooks

[`context-hook.mjs`](context-hook.mjs) handles three hook events. It makes no network calls and
needs no API key: Claude saves checkpoints through the Context MCP server it's connected to.

| Event | What it does |
|---|---|
| `SessionStart` | Tells Claude that ongoing work lives in Context threads, so "continue the Grok import" calls `resume`. After a compaction, asks Claude to save a checkpoint from the fresh summary. |
| `PreCompact` | Its output becomes instructions for the compaction summary: keep the thread id, decisions, exact errors and next steps, so the checkpoint that follows loses nothing. |
| `Stop` | After 40 tool calls with no checkpoint, asks Claude once to save one before finishing. Set `CONTEXT_CHECKPOINT_EVERY` to change the number, or `0` to turn this off. |

Copy the script somewhere stable and add this to `~/.claude/settings.json` (all projects) or a
project's `.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/context-hook.mjs" }] }],
    "PreCompact": [{ "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/context-hook.mjs" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/context-hook.mjs" }] }]
  }
}
```

The `SessionStart` reminder is added to every session where the hook is installed, so install it
per project if you only use Context in some of them.
