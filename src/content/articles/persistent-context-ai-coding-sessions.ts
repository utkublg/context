import type { Article } from "../types";

const article: Article = {
  slug: "persistent-context-ai-coding-sessions",
  kind: "guide",
  title: "Keep Context Across AI Coding Sessions: Claude Code, Cursor, Codex",
  description:
    "Stop re-explaining your project every session. Share one memory and saved work checkpoints between Claude Code, Cursor, Codex and ChatGPT, saved automatically.",
  published: "2026-12-16",
  body: `
<p><strong>The short version:</strong> connect <a href="https://keepyourcontext.com">Context</a> to each coding tool you use (Claude Code, Cursor, Codex) and to your chat apps. Your project facts and preferences live in one place every tool reads. When you stop, the agent saves a <strong>checkpoint</strong> of where the work stands, and any other tool picks it up with "continue the …". In Claude Code, hooks save checkpoints for you, even when the conversation gets compacted. It's free.</p>

<h2>Why coding sessions lose context</h2>
<ul>
  <li><strong>Every session starts blank.</strong> A new Claude Code or Cursor chat doesn't know what you decided yesterday.</li>
  <li><strong>Compaction drops details.</strong> When the context window fills up, the tool summarizes older messages. Exact error messages, rejected approaches and the reason for a decision are often the first to go. See <a href="/guides/context-window-full">what to do when your context window is full</a>.</li>
  <li><strong>Each tool has its own memory.</strong> CLAUDE.md, AGENTS.md and Cursor's rules are useful, but each tool reads its own, and none of them knows what happened in ChatGPT this morning.</li>
</ul>

<h2>What Context keeps</h2>
<p>Two kinds of things, both shared by every connected tool:</p>
<ul>
  <li><strong>Memories:</strong> lasting facts and preferences. "Uses pnpm, not npm." "Wants tests before refactors." "The API is on Cloudflare Workers."</li>
  <li><strong>Work threads:</strong> where a piece of work stands. Each checkpoint holds the goal, what's done, decisions and why, open questions, next steps, and exact text worth keeping, like an error message or a command. With the <code>/checkpoint</code> skill (below), the agent also notes the repo, branch, last commit and pull request.</li>
</ul>
<p>You can read and edit all of it on the website, so you always know what the next session will start from.</p>

<h2>Set it up</h2>
<p>Coding tools sign in like the chat apps, so they work on the Free plan with no API key. Your <a href="/connect">Connect page</a> has each step with copy buttons.</p>
<h3>Claude Code</h3>
<pre>claude mcp add --transport http context https://keepyourcontext.com/mcp</pre>
<p>Then type <code>/mcp</code> in Claude Code, pick context and sign in. Click <strong>Allow</strong> when your browser opens Context.</p>
<h3>Cursor</h3>
<p>Use the <a href="/connect?app=cursor">Add to Cursor</a> button on the Connect page, click <strong>Install</strong>, then <strong>Connect</strong> next to Context in Cursor's MCP settings, and <strong>Allow</strong> on the Context page.</p>
<h3>Codex</h3>
<pre>codex mcp add context --url https://keepyourcontext.com/mcp</pre>
<p>If your browser doesn't open by itself, run <code>codex mcp login context</code>, then click <strong>Allow</strong>.</p>
<h3>Your chat apps</h3>
<p>Add ChatGPT (from its <a href="/guides/chatgpt-memory-plugin">plugin directory</a>), Claude, Gemini or Grok too, so planning in a chat and building in your editor share the same picture.</p>

<h2>Save and resume work</h2>
<p>When you stop, say <strong>"checkpoint"</strong> (or "save where we are"). Later, in any connected tool, say <strong>"continue the auth refactor"</strong>, or describe it: "continue that login bug from last week". The agent loads the latest checkpoint and carries on. The receipt gives you a phrase to use in a fresh chat. Open the thread on your <a href="/work">Work</a> page to see the saved state.</p>
<p>For a rule that belongs to one repo, ask “Pin Runtime to Node 22 for the auth refactor.” Keep general coding preferences in shared memory. When switching to an editor without Context, open the thread, edit the project brief and choose <strong>Copy brief</strong>. On Pro, a checkpoint that proposes a different value for the same Runtime pin gives you a choice on the project page. <a href="/docs#work">See how project pins and review work</a>.</p>

<h2>Make it automatic in Claude Code</h2>
<p>Context's <a href="https://github.com/utkublg/context/tree/main/integrations">integrations</a> include Claude Code hooks and a <code>/checkpoint</code> skill. The hooks make no network calls and need no key:</p>
<ul>
  <li><strong>Before compaction:</strong> tells Claude to keep the thread, decisions, exact errors and next steps in its summary.</li>
  <li><strong>After compaction:</strong> asks Claude to save a checkpoint from the fresh summary, so nothing is lost.</li>
  <li><strong>At session start:</strong> reminds Claude that ongoing work lives in Context, so "continue the …" just works.</li>
  <li><strong>On long sessions:</strong> after 40 tool calls with no checkpoint, asks Claude once to save one.</li>
</ul>
<p>The <code>/checkpoint</code> skill also works in Codex. Setup takes two minutes: see the <a href="https://github.com/utkublg/context/blob/main/integrations/claude-code/README.md">integration README</a>.</p>

<h2>Context vs CLAUDE.md, AGENTS.md and rules</h2>
<p>Keep using them for things that belong to the repo, like build commands and code style, because they travel with the code. Use Context for what belongs to you and your work in progress: your preferences across projects, decisions made in a chat, and where you left off.</p>

<h2>Common questions</h2>
<h3>Does it record my whole session?</h3>
<p>No. The agent saves short checkpoints and facts, and you can read every one. Context never sees your code unless the agent puts some in a checkpoint, and it's told not to save secrets or passwords.</p>
<h3>Is it free?</h3>
<p>Yes. Free keeps the newest checkpoints of each thread and folds older ones into a summary. <a href="/#pricing">Pro</a> ($5 a month) keeps the full timeline and adds AI summaries, a weekly digest and search by meaning across your work.</p>
<h3>What about other tools, like Windsurf or VS Code?</h3>
<p>Any tool that can connect to a remote MCP server with sign-in can use Context: add <code>https://keepyourcontext.com/mcp</code>. Tools that only take a key can use a Pro <a href="/docs#api">API key</a>.</p>
`
};

export default article;
