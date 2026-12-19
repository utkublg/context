// Free tools that work without signing in (/tools). Each one does its work in the browser
// (public/tools/*.js): pasted text and dropped files never reach our server.
import { html, raw } from "hono/html";
import { Crab, layout } from "./views";
import { CONTEXT_WINDOWS, CONTEXT_WINDOWS_CHECKED } from "./models";

const TOOLS = [
  {
    path: "/tools/context-window",
    name: "Context window checker",
    blurb: "Paste text or drop files and see if they fit in ChatGPT, Claude, Gemini, Grok and other models."
  },
  {
    path: "/tools/continue-in-new-chat",
    name: "Continue in a new chat",
    blurb: "Chat too long? One prompt writes a handoff note, so a fresh chat picks up where you left off."
  },
  {
    path: "/tools/chatgpt-export-viewer",
    name: "ChatGPT export viewer",
    blurb: "Open your ChatGPT data export, search every chat, and save them as Markdown. Your file stays on your computer."
  },
  {
    path: "/what-ai-knows",
    name: "What does your AI think about you?",
    blurb: "One message shows what ChatGPT, Claude or Gemini believes about you, and what it only guessed."
  }
];

/** The sign-up box at the end of each tool. */
const cta = (title: string, text: string) => html`<div class="final wak-cta">
    ${Crab("happy")}
    <div>
      <h2>${title}</h2>
      <p>${text}</p>
      <div class="hero-cta">
        <a class="btn btn-primary" href="/login">Try Context free</a>
        <small>Free. Sign in with Google.</small>
      </div>
    </div>
  </div>`;

const more = (except: string) => html`<h2 style="margin-top:48px">More free tools</h2>
  <ul class="tool-list">
    ${TOOLS.filter((t) => t.path !== except).map((t) => html`<li><a href="${t.path}"><b>${t.name}</b><span>${t.blurb}</span></a></li>`)}
  </ul>`;

export function toolsIndexPage() {
  const description = "Free tools for people who use ChatGPT, Claude, Gemini and other AI apps. No sign-up, and your text stays in your browser.";
  return layout(
    "Free AI tools | Context",
    html`<h1>Free tools</h1>
      <p class="lead">Small tools for getting more out of your AI apps. No sign-up, and nothing you paste leaves your browser.</p>
      <ul class="tool-list">
        ${TOOLS.map((t) => html`<li><a href="${t.path}"><b>${t.name}</b><span>${t.blurb}</span></a></li>`)}
      </ul>`,
    { current: "/tools", meta: { description, path: "/tools" } }
  );
}

// --- Context window checker -----------------------------------------------------------

const fmtTokens = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(2)}M` : `${Math.round(n / 1000)}K`);

export function contextWindowPage() {
  const description = "Will it fit? Paste text or drop files to estimate tokens and see which AI models' context windows fit it: ChatGPT, Claude, Gemini, Grok and more.";
  const data = JSON.stringify(CONTEXT_WINDOWS.map((m) => ({ name: m.name, vendor: m.vendor, context: m.context, limit: m.maxInput ?? m.context }))).replace(/</g, "\\u003c");
  const checked = new Date(`${CONTEXT_WINDOWS_CHECKED}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return layout(
    "Context window checker: will it fit? | Context",
    html`<h1>Context window checker</h1>
      <p class="lead">Paste text or drop files to see roughly how many tokens they are, and which AI models can read them in one go. It all happens in your browser: nothing is uploaded.</p>
      <div class="drop" id="cw-drop">
        <textarea id="cw-text" placeholder="Paste text, code or a document here" aria-label="Text to check"></textarea>
        <span class="drop-row">Or drop text files here, or choose them: <input type="file" id="cw-files" multiple aria-label="Choose text files"></span>
      </div>
      <div id="cw-out" class="cw-out" hidden>
        <div class="stats"><div><b id="cw-tokens">0</b><span>tokens, roughly</span></div></div>
        <p class="muted" id="cw-detail"></p>
        <div class="row"><button class="btn btn-ghost btn-small" type="button" id="cw-clear">Clear</button></div>
      </div>
      <div class="table-scroll"><table class="stats-table cw-table">
        <thead><tr><th>Model</th><th class="n">Context window</th><th>Fits?</th></tr></thead>
        <tbody id="cw-rows">
          ${CONTEXT_WINDOWS.map((m) => html`<tr><td><b>${m.name}</b> <span class="muted">${m.vendor}</span></td><td class="n">${fmtTokens(m.context)}</td><td><small class="muted">${m.note ?? ""}</small></td></tr>`)}
        </tbody>
      </table></div>
      <p class="muted" style="font-size:.88rem">Token counts are estimates (about 4 characters a token in English; each model's tokenizer differs, so allow about 15% either way). Window sizes are from each maker's own pages, checked on ${checked}. Chat apps give you less than the model's full window, and depend on your plan; part of the window also goes to the app's own instructions and memory. Leave room for the answer: the reply comes out of the same window. Looking for o4-mini, o3 or GPT-5? OpenAI has retired them.</p>
      <script type="application/json" id="cw-models">${raw(data)}</script>
      <script src="/tools/context-window.js" defer></script>

      <h2>What happens when the window is full?</h2>
      <p>The app either stops you ("this conversation is too long") or quietly summarizes older messages, which loses details like exact errors and why you made a decision. Before that happens, move to a fresh chat with a handoff note: <a href="/tools/continue-in-new-chat">get the prompt</a>, or read <a href="/guides/context-window-full">context window full: compact, start fresh, or checkpoint</a>.</p>
      <h2>What's a token?</h2>
      <p>Models read text in small pieces called tokens: a short word is one token, a long word two or three. In English a token is about 4 characters, or three quarters of a word. Code, numbers and other languages use more tokens for the same amount of text.</p>
      <h2>Sources</h2>
      <ul class="muted" style="font-size:.9rem">
        ${[...new Set(CONTEXT_WINDOWS.map((m) => m.source))].map(
          (src) => html`<li><a href="${src}" rel="noopener">${new URL(src).hostname}${new URL(src).pathname.replace(/\/$/, "")}</a>: ${CONTEXT_WINDOWS.filter((m) => m.source === src).map((m) => m.name).join(", ")}</li>`
        )}
      </ul>
      ${cta("Never re-explain yourself in a new chat.", "Context gives ChatGPT, Claude, Gemini and Grok one memory. Say “checkpoint” when a chat gets long, then “continue” in a fresh chat or another app.")}
      ${more("/tools/context-window")}`,
    { current: "/tools", meta: { description, path: "/tools/context-window" } }
  );
}

// --- Continue in a new chat -----------------------------------------------------------

export const HANDOFF_PROMPT = `I'm going to continue this in a new chat. Write a handoff note I can paste there, so a fresh assistant can pick up exactly where we are without me re-explaining anything.

Use these headings:
1. Goal: what we're trying to achieve, in one or two sentences.
2. Where it stands: what's done and what's in progress.
3. Decisions and why: what we decided, including options we ruled out and the reason.
4. Open questions: anything still undecided or unknown.
5. Next steps: in order, starting with the very next one.
6. Exact text to keep: error messages, commands, code, names, numbers and quotes, copied word for word.
7. About me: preferences and background I've shared that matter for this work.

Be complete but don't pad. Leave out anything that no longer matters. Put the whole note in one code block so I can copy it.`;

export function continueInNewChatPage() {
  const description = "Chat too long or too slow? Copy one prompt and get a handoff note that lets a new ChatGPT, Claude or Gemini chat pick up exactly where you left off.";
  return layout(
    "Continue a ChatGPT or Claude chat in a new chat | Context",
    html`<div class="wak-hero">
        ${Crab("curious", "A curious hermit crab")}
        <div>
          <h1>Continue in a new chat</h1>
          <p class="lead">Chat too long, too slow, or forgetting things? Move to a fresh chat without losing where you were.</p>
        </div>
      </div>
      <ol class="steps" style="margin-top:28px">
        <li><div>
          <p>In the chat that's too long, send this message.</p>
          <div class="row" style="margin-top:12px"><button class="btn btn-primary" type="button" data-copy="handoff">Copy the message</button></div>
          <pre id="handoff">${HANDOFF_PROMPT}</pre>
        </div></li>
        <li><div><p>Copy the note it writes. Check the <b>exact text</b> section: errors, commands and numbers should be word for word.</p></div></li>
        <li><div><p>Start a new chat, in the same app or a different one, paste the note, and add: <b>“Continue from the next steps.”</b></p></div></li>
      </ol>
      <p class="muted" style="margin-top:20px">Works in ChatGPT, Claude, Gemini, Grok, Cursor and any other AI app. Do it before the chat is completely full: once the app has started summarizing older messages, some details are already gone.</p>
      <h2>Why long chats go wrong</h2>
      <p>Every model has a <a href="/tools/context-window">context window</a>: a limit on how much of the chat it can read at once. Near the limit, apps slow down, stop you, or drop older messages, and the assistant starts forgetting what you told it at the start. A short, complete handoff note gives a new chat everything that matters and nothing that doesn't.</p>
      ${cta("Skip the copying: say “checkpoint”.", "With Context, ask your connected app to save where you are. Your receipt gives you the phrase to use in a fresh chat. You can also open Work and copy an updated project brief into any app. Free.")}
      ${more("/tools/continue-in-new-chat")}`,
    { current: "/tools", meta: { description, path: "/tools/continue-in-new-chat" } }
  );
}

// --- ChatGPT export viewer ------------------------------------------------------------

export function exportViewerPage() {
  const description = "Open your ChatGPT data export (the .zip or conversations.json), search every chat and download them as Markdown. Free, and your file never leaves your computer.";
  return layout(
    "ChatGPT export viewer: read and convert conversations.json | Context",
    html`<h1>ChatGPT export viewer</h1>
      <p class="lead">Open your ChatGPT data export, search every chat, and save them as Markdown. Your file is read in this browser tab and never uploaded.</p>
      <label class="drop" id="ev-drop">
        <span><b>Drop your ChatGPT export here</b> (the .zip, or conversations.json from inside it)</span>
        <input type="file" id="ev-file" accept=".zip,.json,application/zip,application/json" aria-label="Choose your ChatGPT export">
      </label>
      <p id="ev-status" class="note" hidden></p>
      <div id="ev-app" hidden>
        <p id="ev-summary" class="muted"></p>
        <div class="row ev-actions">
          <button class="btn btn-ghost btn-small" type="button" id="ev-all-zip">Download all as Markdown (.zip)</button>
          <button class="btn btn-ghost btn-small" type="button" id="ev-all-md">Download all in one .md file</button>
        </div>
        <div class="ev-grid">
          <div>
            <input type="search" id="ev-search" placeholder="Search titles and messages" aria-label="Search chats">
            <p class="muted" id="ev-count" style="font-size:.88rem;margin:8px 0"></p>
            <div id="ev-list" class="ev-list"></div>
          </div>
          <div id="ev-view" class="ev-view"></div>
        </div>
      </div>
      <script src="/tools/export-viewer.js" defer></script>

      <h2>How to get your ChatGPT export</h2>
      <ol>
        <li>In ChatGPT, open <b>Settings → Data controls</b>.</li>
        <li>Click <b>Export data</b>, then <b>Confirm export</b>.</li>
        <li>OpenAI emails you a download link, usually within minutes. It expires after 24 hours.</li>
        <li>Download the .zip and drop it above. No need to unzip it.</li>
      </ol>
      <p class="muted">OpenAI moves these settings now and then. If yours look different, see OpenAI's help article on exporting your ChatGPT history and data.</p>
      <h2>Is it private?</h2>
      <p>Yes. This page reads the file with your browser's own code and has nothing that uploads it: you can turn off your internet after the page loads and it still works. The code is <a href="https://github.com/utkublg/context/blob/main/public/tools/export-viewer.js">open source</a>.</p>
      <h2>What it shows</h2>
      <p>Your messages and ChatGPT's replies, for the version of each chat you last saw (edited branches are left out). Images show as [image]. Hidden system messages and tool calls are skipped.</p>
      ${cta("Moving to Claude or Gemini? Take what ChatGPT knows about you.", "Your chats are one thing; what ChatGPT has learned about you is another. Context brings that in with one message, and then ChatGPT, Claude, Gemini and Grok all share it.")}
      ${more("/tools/chatgpt-export-viewer")}`,
    { current: "/tools", meta: { description, path: "/tools/chatgpt-export-viewer" } }
  );
}
