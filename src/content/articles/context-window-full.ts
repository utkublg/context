import type { Article } from "../types";

const article: Article = {
  slug: "context-window-full",
  kind: "guide",
  title: "Context Window Full? Compact, Start Fresh, or Checkpoint",
  description:
    "What happens when your AI's context window fills up, what compaction loses, and how to carry on in a fresh chat without re-explaining everything.",
  published: "2026-12-16",
  body: `
<p><strong>The short version:</strong> when a chat or coding session fills its context window, the app either stops you or <strong>compacts</strong>: it replaces older messages with a summary. Compaction keeps you going, but it loses detail, and it's often the details you need (an exact error, why you rejected an approach). The safest way through is to save a <strong>checkpoint</strong> of where the work stands, start a fresh chat, and resume from it.</p>

<h2>What a context window is</h2>
<p>A model can only read a certain amount of text at once: your messages, its replies, files and tool results. That limit is the context window, measured in tokens (a token is roughly three quarters of an English word). To see how big each model's window is, and whether your text fits, try the free <a href="/tools/context-window">context window checker</a>. Bigger windows help, but every window fills eventually, and long, tool-heavy coding sessions fill them fastest.</p>

<h2>What apps do when it's full</h2>
<ul>
  <li><strong>Stop:</strong> some chat apps tell you the conversation is too long and ask you to start a new one.</li>
  <li><strong>Compact automatically:</strong> coding agents like Claude Code summarize older messages and keep going. Claude Code also has <code>/compact</code> to do it yourself, and you can add instructions: <code>/compact keep the failing test output and the plan</code>.</li>
  <li><strong>Quietly drop or summarize old messages:</strong> some apps do this without telling you, which is when an assistant "forgets" something you said an hour ago.</li>
</ul>

<h2>What compaction loses</h2>
<p>A summary keeps the gist. It tends to lose:</p>
<ul>
  <li>Exact text: error messages, commands, IDs, file paths</li>
  <li>Why a decision was made, and which options were ruled out</li>
  <li>Small preferences you mentioned once</li>
  <li>Open questions that weren't answered yet</li>
</ul>
<p>Lose those and the agent may retry something that already failed, or undo a decision you made on purpose.</p>

<h2>Option 1: Compact, with instructions</h2>
<p>If you want to stay in the same session, tell the tool what to keep. In Claude Code: <code>/compact keep the exact error, the decisions and the next steps</code>. It's quick, but the summary still lives only in that session.</p>

<h2>Option 2: Start fresh with a handoff note</h2>
<p>Ask the assistant to write a handoff note for a fresh chat: the goal, what's done, decisions and why, open questions, next steps, and any exact text you'll need. Our free <a href="/tools/continue-in-new-chat">continue in a new chat</a> page has a ready-made prompt. Copy the note into a new chat. This works anywhere, but you have to keep the note somewhere and paste it each time.</p>

<h2>Option 3: Checkpoint and resume, in any app</h2>
<p><a href="https://keepyourcontext.com">Context</a> turns Option 2 into one word. Say <strong>"checkpoint"</strong>, and the assistant saves the handoff note (goal, decisions, exact text, next steps) to your Context. Open a fresh chat, in the same app or a different one, and say <strong>"continue the …"</strong>. The checkpoint receipt gives you the phrase to use. The new chat can load your saved state and next steps.</p>
<p>If the fresh chat has no Context connection, open the thread on your <a href="/work">Work</a> page. Check its project brief, remove anything you want to leave out, choose <strong>Copy brief</strong>, and paste it into the new chat. The saved thread keeps its original content. <a href="/docs#work">Read the handoff walkthrough</a>.</p>
<ul>
  <li><strong>It works across apps:</strong> run out of room in ChatGPT, continue in Claude or Cursor.</li>
  <li><strong>It survives compaction:</strong> in Claude Code, Context's hooks tell Claude what to keep before compacting, and save a checkpoint right after. See <a href="/guides/persistent-context-ai-coding-sessions">keep context across AI coding sessions</a>.</li>
  <li><strong>You can read it:</strong> every checkpoint shows on your <a href="/work">Work</a> page.</li>
</ul>
<p>It's free: <a href="/login">sign in with Google</a> and add Context to your apps from the <a href="/connect">Connect page</a>.</p>

<h2>Tips to fill the window more slowly</h2>
<ul>
  <li>Start a new chat for each new task, instead of one long chat for everything.</li>
  <li>Ask for the part of a file or log you need, not the whole thing.</li>
  <li>Keep lasting facts (your stack, your preferences) in memory instead of repeating them in every chat.</li>
  <li>Checkpoint at natural stopping points, not only when the window is nearly full.</li>
</ul>
`
};

export default article;
