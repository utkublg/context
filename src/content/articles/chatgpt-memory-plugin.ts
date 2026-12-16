import type { Article } from "../types";

const article: Article = {
  slug: "chatgpt-memory-plugin",
  kind: "guide",
  title: "A Memory Plugin for ChatGPT That Claude and Gemini Share",
  description:
    "Context is a memory plugin in ChatGPT's plugin directory. Add it in a minute, see every memory it keeps, and share it with Claude, Gemini, Grok and Cursor.",
  published: "2026-12-16",
  body: `
<p><strong>The short version:</strong> Context is a free memory plugin in ChatGPT's plugin directory. <a href="https://chatgpt.com/plugins/plugin_asdk_app_6af55f7e7fa88191a0dd9331a8cd7b72">Open it in ChatGPT</a>, click <strong>Connect</strong>, and click <strong>Allow</strong> on the Context page. No developer mode and no server address to paste. From then on ChatGPT saves lasting facts about you to Context and checks them before it answers, and so can Claude, Gemini, Grok and coding tools like Cursor.</p>

<h2>Why use a plugin when ChatGPT has memory?</h2>
<p>ChatGPT's own memory works, but it has three limits:</p>
<ul>
  <li><strong>It stays in ChatGPT.</strong> Claude, Gemini and your coding tools can't read it, so each one keeps its own half-picture of you.</li>
  <li><strong>Part of it has no list.</strong> ChatGPT also learns from your past chats, and that part shapes answers without showing you what it took. See <a href="/guides/what-does-chatgpt-know-about-me">What does ChatGPT know about me?</a></li>
  <li><strong>It's hard to tell what changed.</strong> You see the memory as it is now, not which chat added it or what it said before.</li>
</ul>
<p>A memory plugin keeps those facts somewhere you can read and every AI app can use.</p>

<h2>How to add Context to ChatGPT</h2>
<ol>
  <li><a href="https://keepyourcontext.com/login">Sign in to Context</a> with Google. It's free.</li>
  <li>Open <a href="https://chatgpt.com/plugins/plugin_asdk_app_6af55f7e7fa88191a0dd9331a8cd7b72">Context in ChatGPT's plugin directory</a>. If you search the directory instead, many plugins are called Context: pick the one by <strong>DialVia Limited</strong>.</li>
  <li>Click <strong>Connect</strong>.</li>
  <li>ChatGPT sends you to Context. Click <strong>Allow</strong>.</li>
</ol>
<p>Then paste Context's note into <strong>Settings → Personalization → Custom instructions</strong>, so ChatGPT checks Context in every chat without being asked. Your <a href="/connect?app=chatgpt">Connect page</a> has the note with a copy button.</p>

<h2>What it does in ChatGPT</h2>
<ul>
  <li><strong>Answers with your background in mind.</strong> Before replying to anything that depends on who you are, ChatGPT can look up your projects, preferences, goals and rules.</li>
  <li><strong>Saves what lasts.</strong> When you share something worth keeping, or say "sync Context", ChatGPT saves it as a short sentence.</li>
  <li><strong>Keeps itself tidy.</strong> It updates facts that change, merges duplicates and forgets anything you ask it to.</li>
  <li><strong>Carries work between apps.</strong> Say "checkpoint" to save where a piece of work stands, then "continue the …" in Claude or Cursor. See <a href="/docs#work">Carry work between apps</a>.</li>
</ul>

<h2>You can see every memory</h2>
<p>Everything ChatGPT saves shows up on your <a href="/">Context page</a>, with:</p>
<ul>
  <li>Whether you said it, or the AI guessed it</li>
  <li>Which app saved it, and when</li>
  <li>Buttons to confirm, edit or forget it</li>
</ul>
<p>You can download everything as Markdown or JSON, or delete your account, and every connected app loses access. Memories are never sold and never used to train AI. With Pro, every edit is kept, so you can see what changed and undo it.</p>

<h2>Use the same memory in other apps</h2>
<p>This is the part ChatGPT's own memory can't do. Add Context to <a href="/connect?app=claude">Claude</a>, <a href="/connect?app=gemini">Gemini</a>, <a href="/connect?app=grok">Grok</a>, <a href="/connect?app=cursor">Cursor</a>, <a href="/connect?app=claude-code">Claude Code</a> or <a href="/connect?app=codex">Codex</a>, and what you told ChatGPT on Tuesday is there on Friday. To bring in what ChatGPT already knows, use <a href="/import">Import</a>: send ChatGPT one message and paste its answer back.</p>

<h2>Common questions</h2>
<h3>Is it free?</h3>
<p>Yes. Free has no set limit on memories for personal use. <a href="/#pricing">Pro</a> ($5 a month) adds full history, search by meaning, weekly cleanup, Google Drive backups and API keys.</p>
<h3>ChatGPT doesn't use it in a chat. Why?</h3>
<p>ChatGPT decides when to call a plugin. Adding Context's note to your custom instructions makes it check every time. You can also name it: "check Context for my running plan".</p>
<h3>How is this different from MemoryPlugin?</h3>
<p>Both are in ChatGPT's plugin directory. MemoryPlugin is paid (from $89 a year after a 7-day trial) and also offers a browser extension and chat history import. Context is free, open source, and shows who saved each memory. See <a href="/guides/context-vs-memoryplugin">Context vs MemoryPlugin</a>.</p>
`
};

export default article;
