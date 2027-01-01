import { projectBrief, latestChanges, type ProjectFact, type handoffStats } from "./handoffs";
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import type { AuthRequest, ClientInfo } from "@cloudflare/workers-oauth-provider";
import { CATEGORIES, CATEGORY_LABELS, MAX_ACTIVE, MAX_CONTENT, MAX_TOTAL_ROWS, type Category, type HistoryEntry, type Memory, type Plan } from "./memories";
import { PRO_PRICE_LABEL } from "./stripe";
import { MAX_REFERRAL_REWARDS, type ReferralStats } from "./referrals";
import { crab, crabMark, type Mood } from "./crab";
import { CATEGORY_ICON, pixel, tone, type PixelIcon } from "./card";
import { articlePath, type Article } from "./content";
import type { ActiveUsers, SetupProgress, SourceStats } from "./funnel";
import type { PageStats } from "./pages";
import { proLink, type ProStats } from "./pro-interest";
import { canImport, IMPORT_PHRASE } from "./importer";
import type { ApiKey } from "./apikeys";
import type { BackupInfo } from "./backup";
import type { SuggestionView } from "./cleanup";
import {
  CARRIED_ID,
  FREE_CHECKPOINTS_PER_THREAD,
  MAX_CHECKPOINTS,
  mergeCheckpoints,
  statusLabel,
  type Checkpoint,
  type Thread,
  type ThreadSummary
} from "./threads";
import type { ThreadHit } from "./thread-search";
import type { Digest } from "./digest";

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

/** Operator details shown on public pages; set in wrangler.jsonc vars. */
export interface Site {
  company: string;
  email: string;
  mcpUrl: string;
  /** Public repository (SOURCE_URL); the docs link to it when set. */
  source?: string;
}

/** The crab on its own little dark screen, for light pages: it is drawn in cream lines. On grape or
 *  dark sections use `raw(crab(...))` without the screen. */
export const Crab = (mood: Mood, label = "") => raw(`<span class="crab-tile">${crab(mood, label)}</span>`);
const MAX = MAX_ACTIVE.toLocaleString("en");

interface PageOpts {
  signedIn?: boolean;
  /** Path of the nav link to mark as the current page. */
  current?: string;
  /** Nav for the landing page, which links to its own sections. */
  landing?: boolean;
  /** Search and sharing details for public pages. */
  meta?: PageMeta;
}

/** Canonical address of public pages, for search engines and link previews. */
export const SITE_URL = "https://keepyourcontext.com";
const DEFAULT_DESCRIPTION = "One memory for all your AI apps. Tell ChatGPT something once, and Claude, Gemini and Grok know it too.";

interface PageMeta {
  description: string;
  /** Path of the page, e.g. "/guides/foo"; becomes the canonical and og:url. */
  path: string;
  type?: "website" | "article";
  /** Structured data, rendered as JSON-LD. */
  jsonLd?: Record<string, unknown>;
}

// The company and source link in the footer. Set from COMPANY_NAME and SOURCE_URL once per
// request (see web.ts), so every page gets them without threading Site through each view.
let footerCompany = "";
let footerSource = "";
export function setFooter(company: string, source = ""): void {
  footerCompany = company;
  footerSource = source;
}

// JSON inside <script> must not be able to close the tag.
const jsonLd = (data: Record<string, unknown>) =>
  raw(`<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`);

// Every page shares this frame. Styles and fonts are static files (public/), cached by the browser.
function shell(title: string, body: Html, opts: PageOpts = {}): Html {
  const link = (href: string, label: string) =>
    html`<a href="${href}" ${opts.current === href ? raw('aria-current="page"') : ""}>${label}</a>`;
  const nav = opts.signedIn
    ? html`${link("/", "Memories")}${link("/work", "Work")}${link("/import", "Import")}${link("/connect", "Connect")}${link("/history", "History")}${link("/invite", "Invite")}${link("/account", "Account")}
        <form class="inline" method="post" action="/logout"><button>Sign out</button></form>`
    : html`<a class="hide-sm" href="${opts.landing ? "#how" : "/#how"}">How it works</a>
        <a class="hide-sm" href="${opts.landing ? "#pricing" : "/#pricing"}">Pricing</a>
        <a class="hide-sm" href="/tools" ${opts.current === "/tools" ? raw('aria-current="page"') : ""}>Free tools</a>
        <a class="hide-sm" href="/guides" ${opts.current === "/guides" ? raw('aria-current="page"') : ""}>Guides</a>
        <a href="/login">Sign in</a>
        <a class="btn btn-primary btn-small" href="/login">Get started</a>`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<meta name="description" content="${opts.meta?.description ?? DEFAULT_DESCRIPTION}">
${opts.meta
  ? html`<link rel="canonical" href="${SITE_URL}${opts.meta.path}">
<meta property="og:site_name" content="Context">
<meta property="og:type" content="${opts.meta.type ?? "website"}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${opts.meta.description}">
<meta property="og:url" content="${SITE_URL}${opts.meta.path}">
<meta property="og:image" content="${SITE_URL}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="The Context hermit crab next to the words: One memory for all your AI apps.">
<meta name="twitter:card" content="summary_large_image">
${opts.meta.jsonLd ? jsonLd(opts.meta.jsonLd) : ""}`
  : ""}
<meta name="theme-color" content="#4a2f8f">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/onest-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/unbounded-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts/fonts.css">
<link rel="stylesheet" href="/site.css">
<script>document.documentElement.classList.add("js")</script>
</head>
<body>
<header class="nav${opts.signedIn ? " signed-in" : ""} on-dark"><div class="wrap">
  <a class="brand" href="/">${raw(crabMark())}Context</a>
  ${opts.signedIn
    ? html`<button class="menu-btn" type="button" aria-expanded="false" aria-controls="site-nav" aria-label="Menu"><span></span></button>`
    : ""}
  <nav class="nav-links" id="site-nav" aria-label="Main">${nav}</nav>
</div></header>
${body}
<footer class="site"><div class="wrap">
  <span>© ${new Date().getFullYear()} Context${footerCompany ? html` · by ${footerCompany}` : ""}</span>
  <nav aria-label="Footer"><a href="/tools">Free tools</a><a href="/what-ai-knows">What AI knows</a><a href="/guides">Guides</a><a href="/blog">Blog</a><a href="/docs">Help</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/support">Support</a>${footerSource ? html`<a href="${footerSource}">Source code</a>` : ""}</nav>
</div></footer>
<script>
  // Phone menu: the button shows and hides the links (CSS only hides them when this script runs).
  const menu = document.querySelector(".menu-btn");
  if (menu) {
    const header = menu.closest(".nav");
    const setOpen = (open) => { header.classList.toggle("open", open); menu.setAttribute("aria-expanded", String(open)); };
    menu.addEventListener("click", () => setOpen(!header.classList.contains("open")));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") setOpen(false); });
    document.addEventListener("click", (e) => { if (!header.contains(e.target)) setOpen(false); });
  }
  // Any button with data-copy="<element id>" copies that element's text.
  document.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-copy]");
    if (!btn) return;
    const el = document.getElementById(btn.dataset.copy);
    const label = btn.textContent;
    try { await navigator.clipboard.writeText((el instanceof HTMLTextAreaElement ? el.value : el.textContent.trim())); btn.textContent = "Copied"; }
    catch { if (el instanceof HTMLTextAreaElement) el.select(); else getSelection().selectAllChildren(el); btn.textContent = "Selected"; }
    setTimeout(() => (btn.textContent = label), 1800);
  });
</script>
</body></html>`;
}

/** An app or text page: the shared frame around a narrow column. */
export function layout(title: string, body: Html, opts: PageOpts = {}): Html {
  return shell(title, html`<main class="app">${body}</main>`, opts);
}

// --- Landing --------------------------------------------------------------------

/** Four AI apps get the same question. With the card in, they know the person; without it, they don't. */
const DEMO: { app: string; without: string; with: string; on?: boolean }[] = [
  {
    app: "ChatGPT",
    without: "Do you eat meat? Any allergies? How many are you cooking for?",
    with: "Mushroom risotto. No meat, and plenty of carbs for Saturday’s long run."
  },
  {
    app: "Claude",
    without: "Happy to help! What do you like, and is there anything you don’t eat?",
    with: "Chickpea stew. It’s meat-free, and it will set you up for Saturday’s run.",
    on: true
  },
  {
    app: "Gemini",
    without: "Tell me about your diet and your goals first.",
    with: "Veggie ramen, ready in 20 minutes. Have seconds. You run on Saturday."
  },
  { app: "Grok", without: "Steak. Medium rare.", with: "Lentil pasta. No meat, and the carbs will help on Saturday." }
];

/** Work saved in one app and picked up in another. */
const SAVED_WORK = [
  { name: "Kitchen rebuild", by: "Saved by ChatGPT on Monday", next: "Claude picks it up: “Marble is out and you have two quotes. Shall we compare the worktops?”" },
  { name: "Race training", by: "Saved by Claude on Tuesday", next: "ChatGPT picks it up: “You’ve done your long run. Want to swap Thursday’s run for a swim?”" },
  { name: "Learning Portuguese", by: "Saved by Gemini yesterday", next: "Grok picks it up: “You’ve nearly got the past tense. Let’s practise ordering at the bakery.”" }
];

const CARD_FACE: [PixelIcon, string][] = [
  ["leaf", "ChatGPT"], ["shoe", "Grok"], ["house", "Gemini"], ["person", "Claude"], ["talk", "ChatGPT"], ["pan", "Grok"],
  ["bolt", "Claude"], ["flag", "Gemini"], ["heart", "ChatGPT"], ["plane", "Claude"], ["clock", "Grok"], ["star", "Gemini"]
];

const REMEMBERS: [PixelIcon, string, string][] = [
  ["leaf", "What you like", "You don’t eat meat. You want the short answer first."],
  ["shoe", "What you’re working towards", "You’re running a half marathon in April."],
  ["person", "Who matters to you", "Your sister Defne lives in Izmir and visits most winters."],
  ["pan", "What you’ve decided", "No marble in the new kitchen. It stains."]
];

// The plans, as on the landing page and the plans page after sign-in.
const FREE_LIST = html`<ul>
    <li>Works with every AI app you connect</li>
    <li>No limit on memories for normal use</li>
    <li>Save work in one app and finish it in another</li>
    <li>See, fix and delete anything your AI saved</li>
    <li>Bring in old memories, search them and download them</li>
    <li>Changes are final. There’s no undo.</li>
  </ul>`;
const PRO_LIST = html`<ul>
    <li>Everything in Free</li>
    <li>Undo any change and get back anything you deleted</li>
    <li>Search by meaning: “dinner ideas” finds “doesn’t eat meat”</li>
    <li>A summary of your week’s work, every Monday</li>
    <li>A weekly check for repeats and out-of-date facts</li>
    <li>Approve changes to a project’s key facts</li>
    <li>Daily backups to your Google Drive</li>
    <li>API keys for your own scripts and tools</li>
  </ul>`;

export function landingPage(site: Site, error?: string, invited = false): Html {
  return shell(
    "Context: one memory for all your AI apps",
    html`<main class="landing">
  <section class="hero grape on-dark">
    <div class="wrap hero-top">
      <h1>One memory for all your AI apps.</h1>
      <div>
        ${error ? html`<p class="warn">${error}</p>` : ""}
        ${invited ? html`<p class="invited">A friend invited you. Join and connect an AI app, and you <b>both get a month of Pro free</b>.</p>` : ""}
        <p class="lead">Tell ChatGPT something once, and Claude, Gemini and Grok know it too. You stop repeating yourself, and you can switch apps without starting over.</p>
        <div class="hero-cta">
          <a class="btn btn-primary" href="/login">Get started free</a>
          <small>Sign in with Google. No card.</small>
        </div>
      </div>
    </div>
    <div class="demo">
      <div class="wrap">
        <p class="demo-intro">Ask four AI apps what to cook tonight. Then plug in your memory card.</p>
        <div class="sets" id="sets">
          ${DEMO.map(
            (d) => html`<button type="button" class="set ${tone(d.app)}" aria-pressed="${d.on ? "true" : "false"}">
            <span class="case">
              <span class="glass"><span class="ask">What should I cook tonight?</span><span class="answer on">${d.with}</span><span class="answer off">${d.without}</span></span>
              <span class="label">${d.app}<span class="led" aria-hidden="true"></span></span>
              <span class="slot"></span>
            </span>
            <span class="port"><span class="plug on"><span>${raw(crab("happy"))}</span></span><span class="plug-in off"><span>Plug in the card</span></span></span>
          </button>`
          )}
        </div>
        <p class="demo-foot">Connect every AI app you use. They all read the same memory.<span>The answers are examples.</span></p>
      </div>
    </div>
  </section>

  <section class="shade">
    <div class="wrap">
      <h2>Stop telling every AI the same things.</h2>
      <ul class="steps3">
        <li><h3>Save time</h3><p>Your AI already has the background, so it can skip the questions and get to the answer.</p></li>
        <li><h3>Save effort</h3><p>No more pasting the same paragraph about yourself into every new chat.</p></li>
        <li><h3>Save yourself the frustration</h3><p>You said on Monday that you don’t eat meat. You shouldn’t get a steak recipe on Tuesday.</p></li>
      </ul>
    </div>
  </section>

  <section id="how">
    <div class="wrap">
      <h2>Set it up once.<br>It takes a few minutes.</h2>
      <ol class="path">
        <li><span class="n" aria-hidden="true">1</span><div><h3>Sign in with Google</h3><p>It’s free, and we don’t ask for a card.</p></div></li>
        <li><span class="n" aria-hidden="true">2</span><div><h3>Connect your AI apps</h3><p>We show you what to click in each one.</p></div></li>
        <li><span class="n" aria-hidden="true">3</span><div><h3>Chat as you always do</h3><p>Your apps save what matters, and check it before they answer.</p></div></li>
      </ol>
    </div>
  </section>

  <section class="shade">
    <div class="wrap split">
      <div class="bigcard">
        <div class="face">
          ${raw(crab("happy", "The Context hermit crab"))}
          <div class="blocks" aria-hidden="true">${CARD_FACE.map(([name, app]) => html`<span class="block ${tone(app)}">${raw(pixel(name))}</span>`)}</div>
        </div>
        <p>Context memory card</p>
      </div>
      <div>
        <h2>It remembers what you’re tired of repeating.</h2>
        <ul class="kinds">
          ${REMEMBERS.map(([name, title, example]) => html`<li><span class="icon">${raw(pixel(name))}</span><div><h3>${title}</h3><p>${example}</p></div></li>`)}
        </ul>
      </div>
    </div>
  </section>

  <section class="deep on-dark">
    <div class="wrap">
      <div class="deep-head">
        <h2>When a better AI comes out, switch that day.</h2>
        <p class="lead">Your memory isn’t locked inside ChatGPT or Claude. Try the new one today. If you don’t like it, go back tomorrow. You lose nothing either way.</p>
      </div>
      <ul class="steps3">
        <li><h3>A new model in an app you use</h3><p>There’s nothing to do. Your memory is already there.</p></li>
        <li><h3>A brand-new app</h3><p>Connect Context to it once. We show you how.</p></li>
        <li class="hit"><h3>Then ask it anything</h3><p>It already knows about the kitchen, the race and what you don’t eat.</p></li>
      </ul>
    </div>
  </section>

  <section id="work">
    <div class="wrap split">
      <div>
        <h2>Start in one app.<br>Finish in another.</h2>
        <p class="lead">Say “checkpoint” and your AI saves what’s done, what you decided and what’s next. Open any other connected app, say “continue”, and it picks up from there.</p>
      </div>
      <div class="loader on-dark" id="loader">
        <p class="t">Saved work</p>
        ${SAVED_WORK.map((w, i) => html`<button type="button" aria-pressed="${i ? "false" : "true"}" data-next="${w.next}"><span>${w.name}</span><small>${w.by}</small></button>`)}
        <p class="out" aria-live="polite">${SAVED_WORK[0].next}</p>
      </div>
    </div>
  </section>

  <section class="shade" id="yours">
    <div class="wrap">
      <h2>It’s your memory.<br>Read it, fix it or delete it.</h2>
      <ul class="owns">
        <li><h3>Fix what’s wrong</h3><p>Every memory shows which app saved it, and whether you said it or the AI guessed.</p></li>
        <li><h3>Choose who reads it</h3><p>No AI app sees your memories until you say yes.</p></li>
        <li><h3>Take it with you</h3><p>Download everything any time. Delete one memory, or all of them.</p></li>
        <li><h3>We never sell it</h3><p>No ads, and we never use it to train AI.${site.source ? html` Don’t take our word for it: <a href="${site.source}">read the code</a>.` : ""}</p></li>
      </ul>
      <p class="try-link"><a href="/what-ai-knows">See what your AI already thinks about you.</a> It’s free, and you don’t need an account.</p>
    </div>
  </section>

  <section id="pricing">
    <div class="wrap">
      <h2>Free for most people.<br>$5 a month if you want more.</h2>
      <div class="plans">
        <div class="plan">
          <h3>Free</h3>
          <p class="price">$0 <small>for as long as you like</small></p>
          ${FREE_LIST}
          <a class="btn btn-primary" href="/login">Start free</a>
        </div>
        <div class="plan pro">
          <h3>Pro</h3>
          <p class="price">$5 <small>a month, or $48 a year</small></p>
          ${PRO_LIST}
          <a class="btn btn-ink" rel="nofollow" href="${proLink("landing")}">Get Pro</a>
          <p class="gift">Or get a month free: <a href="/invite">invite a friend</a>.</p>
        </div>
      </div>
      <p class="fine">Prices include tax. Cancel any time and keep your memories. For personal use, up to ${MAX} memories.</p>
      ${trustBox(site.source)}
    </div>
  </section>

  <section class="questions">
    <div class="wrap">
      <h2>Questions people ask</h2>
      <div class="faq">
        <details><summary>Which AI apps work with Context?</summary>
          <p>ChatGPT, Claude, Gemini and Grok, plus coding tools like Claude Code, Cursor and Codex. Some of them only let you connect Context on a paid plan.</p></details>
        <details><summary>How do I set it up?</summary>
          <p>Sign in with Google, then connect each AI app you use. We show you every step. It takes a few minutes.</p></details>
        <details><summary>Who can see my memories?</summary>
          <p>You, and the AI apps you say yes to.</p></details>
        ${site.source
          ? html`<details><summary>Is Context open source?</summary>
              <p>Yes. <a href="${site.source}">The code is on GitHub</a>, so you can check what happens to your memories. <a href="/version">This page</a> shows which version is running now. You can also run your own copy for yourself.</p></details>`
          : ""}
        <details><summary>Can I start something in one AI app and finish it in another?</summary>
          <p>Yes, and it’s free. Say “checkpoint” and your AI saves where the work stands. Later, ask any connected app to “continue” it, on any device.</p></details>
        <details><summary>Is it really free?</summary>
          <p>Yes. Most people never need to pay. Pro is for people who want undo, search by meaning, summaries of their work, a weekly tidy-up, Google Drive backups and API keys.</p></details>
        <details><summary>How do invites work?</summary>
          <p>Send a friend your link. When they join and connect their first AI app, you both get a month of Pro free.</p></details>
        <details><summary>What happens if I stop paying for Pro?</summary>
          <p>You keep all your memories and all your work. Old versions are deleted after 30 days. Each piece of work keeps its newest ${FREE_CHECKPOINTS_PER_THREAD} checkpoints, with the older ones folded into its summary. Backups, the weekly tidy-up, work summaries and API keys stop.</p></details>
      </div>
    </div>
  </section>

  <section class="grape on-dark last">
    <div class="wrap">
      <div>
        <h2>ChatGPT already knows you.<br>Bring that with you.</h2>
        <p class="lead">Copy one message into ChatGPT or Claude and paste the answer into Context. It takes about 30 seconds.</p>
        <div class="hero-cta">
          <a class="btn btn-primary" href="/login">Get started free</a>
          <small>By signing in you agree to the <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.</small>
        </div>
      </div>
      <div class="art">${raw(crab("waving", "A hermit crab waving"))}</div>
    </div>
  </section>
</main>
<script>
  // Each AI app takes its own memory card, so any number of them can be plugged in at once.
  document.getElementById("sets").addEventListener("click", (e) => {
    const set = e.target.closest(".set");
    if (!set) return;
    set.setAttribute("aria-pressed", String(set.getAttribute("aria-pressed") !== "true"));
    set.classList.add("moved");
  });
  // Pick a piece of saved work to see another app carry on with it.
  const loader = document.getElementById("loader");
  loader.addEventListener("click", (e) => {
    const save = e.target.closest("button");
    if (!save) return;
    loader.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === save)));
    loader.querySelector(".out").textContent = save.dataset.next;
  });
</script>`,
    { landing: true, meta: { description: DEFAULT_DESCRIPTION, path: "/" } }
  );
}

// Plain answers next to sign-up. Each line must stay true to the code and /privacy:
// we store memories, the sign-in email and which apps you allowed; export and account
// deletion (which also cuts off every app) are on the Account page.
function trustBox(source?: string): Html {
  return html`<div class="trust" aria-label="What happens to your data">
    <div><b>What we store</b><span>The memories you and your AI apps save, the email you sign in with, and which AI apps you allowed.</span></div>
    <div><b>Who can read it</b><span>You, and the AI apps you say yes to. We never sell it or use it to train AI.</span></div>
    <div><b>How to leave</b><span>Download your memories, then delete your account. Everything goes, and your AI apps lose access.</span></div>
    <div><b>Your Google account</b><span>Google confirms it’s you and gives us your email address. On Pro you can also turn on backups to your Google Drive, where Context can only see the files it made.</span></div>
    <p class="trust-more"><a href="/privacy#google">Read the privacy policy</a>${source ? html` · <a href="${source}">Read the code</a>` : ""}</p>
  </div>`;
}

// --- What does your AI think about you? (public, no sign-up) ------------------------

export function whatAiKnowsPage(prompt: string): Html {
  const description = "Copy one message into ChatGPT, Claude or Gemini and see what it thinks it knows about you. Free, no sign-up.";
  return layout(
    "What does your AI think about you? | Context",
    html`<div class="wak-hero">
        ${Crab("curious", "A curious hermit crab")}
        <div>
          <h1>What does your AI think about you?</h1>
          <p class="lead">It has been taking notes. Ask to see them. Some will be right. Some will be guesses.</p>
        </div>
      </div>
      <ol class="steps" style="margin-top:28px">
        <li><div>
          <p>Copy this message.</p>
          <div class="row" style="margin-top:12px"><button class="btn btn-primary" type="button" data-copy="prompt">Copy the message</button></div>
          <pre id="prompt">${prompt}</pre>
        </div></li>
        <li><div><p>Paste it into ChatGPT, Claude or Gemini. Use the one you talk to most.</p></div></li>
        <li><div>
          <p>Read what it thinks it knows. Lines marked <span class="tag said">said</span> are things you told it. Lines marked <span class="tag assumed">inferred</span> are things it only guessed.</p>
        </div></li>
      </ol>
      <div class="examples" role="group" aria-label="An example answer">
        <div class="card"><div>Lives in Leeds and works in marketing.</div><div class="meta"><span class="tag said">you said</span></div></div>
        <div class="card"><div>Likes short answers. Hates bullet points.</div><div class="meta"><span class="tag said">you said</span></div></div>
        <div class="card"><div>Probably a night owl. Often asks for help after midnight.</div><div class="meta"><span class="tag assumed">AI guessed</span></div></div>
        <div class="card"><div>Seems to be planning a wedding.</div><div class="meta"><span class="tag assumed">AI guessed</span></div></div>
      </div>
      <p class="hand wak-shot">Send a screenshot to a friend and ask what it got wrong.</p>
      <div class="final wak-cta">
        ${Crab("happy")}
        <div>
          <h2>Fix what it got wrong. Then give it to every AI you use.</h2>
          <p>Paste the answer into Context and correct the bad guesses. ChatGPT, Claude, Gemini and Grok can all use the corrected version.</p>
          <div class="hero-cta">
            <a class="btn btn-primary" href="/login">Get started</a>
            <small>Free. Sign in with Google.</small>
          </div>
        </div>
      </div>`,
    { current: "/what-ai-knows", meta: { description, path: "/what-ai-knows" } }
  );
}

// --- Guides and blog -----------------------------------------------------------------

const KIND = {
  guide: { path: "/guides", name: "Guides", lead: "Short how-tos for getting more out of your AI apps." },
  post: { path: "/blog", name: "Blog", lead: "What we’re building, and what we’ve learned." }
} as const;

const isoDay = (day: string) => formatDate(`${day}T00:00:00Z`);

export function articleIndexPage(kind: Article["kind"], articles: Article[]): Html {
  const k = KIND[kind];
  return layout(
    `${k.name} | Context`,
    html`<h1>${k.name}</h1>
      <p class="lead">${k.lead}</p>
      ${articles.length === 0
        ? html`<div class="empty">${Crab("sleeping")}<p class="lead">Nothing here yet. Check back soon.</p></div>`
        : html`<ul class="article-list">
            ${articles.map(
              (a) => html`<li><a href="${articlePath(a)}"><h2>${a.title}</h2><p>${a.description}</p><time datetime="${a.published}">${isoDay(a.published)}</time></a></li>`
            )}
          </ul>`}`,
    { current: k.path, meta: { description: `${k.name} from Context. ${k.lead}`, path: k.path } }
  );
}

export function articlePage(a: Article): Html {
  const k = KIND[a.kind];
  const path = articlePath(a);
  return layout(
    `${a.title} | Context`,
    html`<article class="prose">
        <p class="article-kicker"><a href="${k.path}">${k.name}</a></p>
        <h1>${a.title}</h1>
        <p class="article-date">
          <time datetime="${a.published}">${isoDay(a.published)}</time>${a.updated && a.updated !== a.published
            ? html` · Updated <time datetime="${a.updated}">${isoDay(a.updated)}</time>`
            : ""}
        </p>
        ${raw(a.body)}
      </article>
      <div class="article-cta">
        ${Crab("waving")}
        <div>
          <h2>One memory for all your AI apps.</h2>
          <p>Tell ChatGPT something once, and Claude, Gemini and Grok know it too.</p>
          <a class="btn btn-primary" href="/login">Try Context free</a>
        </div>
      </div>`,
    {
      current: k.path,
      meta: {
        description: a.description,
        path,
        type: "article",
        jsonLd: {
          "@context": "https://schema.org",
          "@type": "Article",
          headline: a.title,
          description: a.description,
          datePublished: a.published,
          dateModified: a.updated ?? a.published,
          mainEntityOfPage: `${SITE_URL}${path}`,
          author: { "@type": "Organization", name: "Context", url: SITE_URL },
          publisher: { "@type": "Organization", name: "Context", url: SITE_URL }
        }
      }
    }
  );
}

// --- Memories -------------------------------------------------------------------

/** What the home page shows next to the memories: work in progress and connected apps. */
export interface HomeExtras {
  work: ThreadSummary[];
  apps: SetupProgress["apps"];
}

/** The card shows this many blocks at most; the list under it has the others. */
const MAX_BLOCKS = 36;

/** Up to this many memories, the page has them all. A longer list comes in parts. */
export const FULL_LIST = 500;
const FIRST_PART = 10;
export const NEXT_PART = 50;

/** One stretch of a list that comes in parts: what the user said, or what an AI guessed, in one category.
 *  They stay apart, in the order of the full list, so that the "AI guessed" filter has its first ones too. */
export interface ListRun {
  category: Category;
  guess: boolean;
  query: string;
}

const listItem = (m: Memory) => html`<div id="m-${m.id}">${memoryCard(m)}</div>`;

/** A part of a run, and a link to the next one. The link counts from the end of the run: memories that were
 *  changed, forgotten or added since are at the start or gone, so the next part can't skip any. */
export function listPart(run: Memory[], left: number, size: number, of: ListRun): Html {
  const start = Math.max(0, run.length - left);
  const rest = run.length - start - size;
  const next = new URLSearchParams({ category: of.category, left: String(rest), ...(of.guess && { guess: "1" }), ...(of.query && { q: of.query }) });
  return html`${run.slice(start, start + size).map(listItem)}${rest > 0
    ? html`<p class="show-more"${of.guess ? raw(" data-guess") : ""}><a class="btn btn-ghost btn-small" href="/memories/list?${next.toString()}">Show more<span class="vh"> ${of.guess ? "guesses " : ""}from ${CATEGORY_LABELS[of.category]}</span></a></p>`
    : ""}`;
}

/** The next part as a page of its own, for when "Show more" is used without JavaScript. */
export function listPage(part: Html, of: ListRun): Html {
  return layout(
    CATEGORY_LABELS[of.category],
    html`<h1>${CATEGORY_LABELS[of.category]}</h1>
      <p class="muted"><a href="/${of.query ? `?${new URLSearchParams({ q: of.query })}` : ""}">Back to ${of.query ? "the search" : "all your memories"}</a></p>
      <div id="list">${part}</div>`,
    { signedIn: true }
  );
}

const listNames = (names: string[]) => names.join(", ").replace(/, ([^,]*)$/, " and $1");

/** The amber card: one block per memory, coloured by the app that saved it. Without JavaScript a
 *  block jumps to its memory in the list; with it, the memory opens on the screen. */
function memoryBlocks(memories: Memory[], shown: Memory[], selected: Memory): Html {
  const more = memories.length - shown.length;
  const free = Math.max(18, Math.ceil((shown.length + (more ? 1 : 0)) / 6) * 6) - shown.length - (more ? 1 : 0);
  const sources = [...new Map(shown.map((m) => [tone(m.source), tone(m.source) === "tone-other" ? "Other" : m.source])).entries()];
  return html`<section class="memcard" aria-label="Your memory card">
    <div class="blocks" id="blocks">
      ${shown.map(
        (m) => html`<a class="block ${tone(m.source)}${m.explicit ? "" : " guess"}" href="#m-${m.id}" data-pick="${m.id}" data-category="${m.category}" aria-label="${m.content}"${m.id === selected.id ? raw(' aria-current="true"') : ""}>${raw(pixel(CATEGORY_ICON[m.category]))}</a>`
      )}${more ? html`<a class="block more" href="#list" aria-label="See ${more} more in the list">+${more}</a>` : ""}${Array.from({ length: free }, () => html`<span class="block free" aria-hidden="true"></span>`)}
    </div>
    <ul class="legend" aria-label="What the colours mean">
      ${sources.map(([t, name]) => html`<li class="${t}"><i></i>${name}</li>`)}
      ${shown.some((m) => !m.explicit) ? html`<li><i class="q" aria-hidden="true">?</i>AI guessed</li>` : ""}
    </ul>
  </section>`;
}

/** The screen beside the card: the picked memory, large, with the same actions as in the list. */
function memoryScreen(shown: Memory[], selected: Memory): Html {
  return html`<section class="monitor on-dark" id="screen" aria-label="Open memory">
    <div class="glass">
      <span class="mood guessing">${raw(crab("curious"))}</span><span class="mood sure">${raw(crab("happy"))}</span>
      <div id="screen-memory" aria-live="polite" style="display:contents">${memoryCard(selected)}</div>
      <div class="pager"><button type="button" data-step="-1">Previous</button><span id="screen-at">${shown.indexOf(selected) + 1} of ${shown.length}</span><button type="button" data-step="1">Next</button></div>
    </div>
  </section>`;
}

function savedWork(work: ThreadSummary[]): Html {
  return html`<section aria-labelledby="saved-work">
    <h2 id="saved-work">Saved work</h2>
    ${work.length
      ? html`<ul class="saves">${work.map(
          (t) => html`<li><div><b><a href="/work/${t.id}">${t.title}</a></b>
            ${t.last_body?.next_steps?.[0] ? html`<span>Next: ${t.last_body.next_steps[0]}</span>` : ""}
            <span class="muted">${t.last_source ? `Saved by ${t.last_source}, ` : ""}${formatDate(t.updated_at)}</span></div>
            <span class="vh" id="continue-${t.id}">Use Context to continue ${t.title}</span>
            <button class="btn btn-ghost btn-small" type="button" data-copy="continue-${t.id}" aria-label="Copy the line that continues ${t.title}">Copy “continue”</button></li>`
        )}</ul>
        <p>Paste the line into any connected app and it picks up from there. <a href="/work">See all your work</a></p>`
      : html`<p style="margin-top:14px">Nothing saved yet. When you stop in the middle of something, say “checkpoint” in any connected app. Then say “continue” in another.</p>`}
  </section>`;
}

function connectedApps(apps: HomeExtras["apps"]): Html {
  return html`<section aria-labelledby="connected-apps">
    <h2 id="connected-apps">Connected apps</h2>
    ${apps.length
      ? html`<ul class="plugged">${apps.map((a) => html`<li class="${tone(a.app)}"><b>${a.app}</b><span>${a.used ? "Using your memory" : "Connected, not used yet"}</span></li>`)}</ul>`
      : html`<p style="margin:14px 0 18px">No apps yet. Connect one and it can read these memories and add new ones.</p>`}
    <a class="btn btn-ghost btn-small" href="/connect">${apps.length ? "Connect another app" : "Connect an app"}</a>
  </section>`;
}

export function memoriesPage(
  memories: Memory[],
  opts: { query?: string; total?: number; invite?: InviteNote; cleanupCount?: number; conflictCount?: number; setup?: SetupState; finished?: [string, string]; extras?: HomeExtras } = {}
): Html {
  const query = opts.query ?? "";
  const total = opts.total ?? memories.length;
  if (total === 0 && opts.setup) {
    return layout(
      "Your Context",
      html`<h1>Let’s set up Context</h1>
        ${setupChecklist(opts.setup, "Six short steps. Each one ticks itself off when it’s done.")}
        ${opts.setup.apps.length ? firstHandoff() : ""}
        ${opts.invite?.justConnected ? inviteNote(opts.invite) : ""}`,
      { signedIn: true, current: "/" }
    );
  }
  if (total === 0) {
    return layout(
      "Your Context",
      html`<div class="empty">
          ${Crab("curious")}
          <h1>Your memory card is empty</h1>
          <p class="lead">Bring in what your AI already knows about you, or connect an AI app and start chatting.</p>
          <div class="row">
            <a class="btn btn-primary" href="/import">Bring in my memories</a>
            <a class="btn btn-ghost" href="/connect">Connect an AI app</a>
          </div>
        </div>
        ${opts.invite?.justConnected ? inviteNote(opts.invite) : ""}`,
      { signedIn: true, current: "/" }
    );
  }
  const guesses = memories.filter((m) => !m.explicit).length;
  const newest = [...memories].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const shown = newest.length > MAX_BLOCKS ? newest.slice(0, MAX_BLOCKS - 1) : newest;
  // Open on a guess when there is one: checking guesses is the most useful thing to do here.
  const selected = shown.find((m) => !m.explicit) ?? shown[0];
  // The first part of each run always covers the blocks: they're the newest memories, and runs start with the newest.
  const firstParts = (category: Category, items: Memory[]) =>
    [false, true].map((guess) => {
      const run = items.filter((m) => !m.explicit === guess);
      const blocks = run.reduce((n, m, i) => (shown.includes(m) ? i + 1 : n), 0);
      return listPart(run, run.length, Math.max(FIRST_PART, blocks), { category, guess, query });
    });
  const used = CATEGORIES.filter((cat) => memories.some((m) => m.category === cat));
  const sections = used.map((cat) => {
    const items = memories.filter((m) => m.category === cat);
    return html`<section><details class="category" data-category="${cat}" open>
      <summary><h2>${CATEGORY_LABELS[cat]} <small>${items.length}</small></h2></summary>
      ${memories.length > FULL_LIST ? firstParts(cat, items) : items.map(listItem)}
    </details></section>`;
  });
  const appNames = [...new Set((opts.extras?.apps ?? []).map((a) => a.app))];
  return shell(
    "Your Context",
    html`<main>
      <div class="band on-dark"><div class="wrap">
        <h1>What your AI knows about you</h1>
        ${query
          ? html`<p><span id="count">${memories.length}</span> of ${total} memories match “${query}”. <a href="/">Show them all</a></p>`
          : html`<p><span id="count">${memories.length}</span> memor${memories.length === 1 ? "y" : "ies"}${appNames.length ? `, shared with ${listNames(appNames)}` : ""}. Pick a block to read it.${guesses ? " The ones with a ? are guesses, so check those first." : ""}</p>`}
      </div></div>
      <div class="wrap home-body">
        ${opts.setup ? setupChecklist(opts.setup) : opts.finished ? setupFinished(...opts.finished) : ""}
        ${opts.setup?.apps.length ? firstHandoff() : ""}
        ${opts.invite?.justConnected ? inviteNote(opts.invite) : ""}
        ${opts.conflictCount
          ? html`<p class="note">${opts.conflictCount} fact${opts.conflictCount === 1 ? "" : "s"} you brought in disagree${opts.conflictCount === 1 ? "s" : ""} with what Context already knew. <a href="/conflicts">Pick what’s right</a></p>`
          : ""}
        ${opts.cleanupCount
          ? html`<p class="note">${opts.cleanupCount} ${opts.cleanupCount === 1 ? "memory looks" : "memories look"} repeated or out of date. <a href="/cleanup">Tidy up</a></p>`
          : ""}
        ${selected
          ? html`<div class="unit">${memoryBlocks(memories, shown, selected)}${memoryScreen(shown, selected)}</div>`
          : html`<p class="note">Nothing matches “${query}”. Try fewer or shorter words.</p>`}
        ${opts.extras && !query ? html`<div class="pair">${savedWork(opts.extras.work)}${connectedApps(opts.extras.apps)}</div>` : ""}
        <section id="list">
          <div class="list-head">
            <h2>${query ? "Matching memories" : "All your memories"}</h2>
            <form class="search" method="get" action="/" role="search">
              <input type="search" name="q" value="${query}" placeholder="Search your memories" aria-label="Search your memories" maxlength="200">
              <button class="btn btn-primary btn-small">Search</button>
            </form>
            <div class="chips" role="group" aria-label="Show">
              <button type="button" data-show="all" aria-pressed="true">All</button>
              ${guesses ? html`<button type="button" data-show="guess" aria-pressed="false">AI guessed</button>` : ""}
              ${used.map((cat) => html`<button type="button" data-show="${cat}" aria-pressed="false">${CATEGORY_LABELS[cat]}</button>`)}
            </div>
            <p class="muted"><a href="/export/memories.md" download>Download a copy</a></p>
          </div>
          ${sections}
        </section>
        ${opts.invite && !opts.invite.justConnected ? inviteNote(opts.invite) : ""}
      </div>
      </main>
      <template id="edit-form">${editForm()}</template>
      ${SEND_FORM}
      <script>
        const list = document.getElementById("list");
        const blocks = [...document.querySelectorAll("[data-pick]")];
        const screenBox = document.getElementById("screen-memory");
        const cardsFor = (id) => document.querySelectorAll('.card[data-memory="' + id + '"]');
        const blockFor = (id) => blocks.find((b) => b.dataset.pick === id);

        // Put the edit box in a card, the first time it's opened.
        function fillEdit(details) {
          const link = details.querySelector("a");
          if (!link) return;
          const card = details.closest(".card");
          const form = document.importNode(document.getElementById("edit-form").content.firstElementChild, true);
          form.action = link.href;
          form.elements.content.textContent = card.querySelector(".memory-text").textContent;
          form.elements.category.value = card.dataset.category;
          link.replaceWith(form);
        }
        document.querySelectorAll("details.edit[open]").forEach(fillEdit); // opened before this script ran

        // Open a memory on the screen: a copy of its card in the list, so both offer the same actions.
        function pick(id, scroll) {
          const from = list.querySelector('.card[data-memory="' + id + '"]');
          if (!from) return;
          const copy = from.cloneNode(true);
          copy.hidden = false; // the list may be filtered; the screen never is
          copy.querySelectorAll("details").forEach((d) => (d.open = false));
          screenBox.replaceChildren(copy);
          blocks.forEach((b) => (b.dataset.pick === id ? b.setAttribute("aria-current", "true") : b.removeAttribute("aria-current")));
          document.getElementById("screen-at").textContent = blocks.indexOf(blockFor(id)) + 1 + " of " + blocks.length;
          // On a phone the screen sits under the card, so bring it into view.
          if (scroll && matchMedia("(max-width: 900px)").matches) {
            const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
            document.getElementById("screen").scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
          }
        }
        document.addEventListener("click", (e) => {
          const block = e.target.closest("[data-pick]");
          if (block) { e.preventDefault(); return pick(block.dataset.pick, true); }
          const step = e.target.closest("[data-step]");
          if (step && blocks.length) {
            const at = blocks.findIndex((b) => b.getAttribute("aria-current") === "true");
            return pick(blocks[(at + Number(step.dataset.step) + blocks.length) % blocks.length].dataset.pick);
          }
          const chip = e.target.closest("[data-show]");
          if (chip) return show(chip.dataset.show);
          const more = e.target.closest(".show-more a");
          if (more && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); return showMore(more.parentElement); }
          if (e.target.matches("details.edit > summary")) fillEdit(e.target.parentElement);
          // Cancel closes the edit box.
          if (e.target.matches("[data-close]")) e.target.closest("details").open = false;
        });

        // Show one kind of memory in the list. The blocks up on the card stay as they are.
        let showing = "all";
        function show(kind) {
          showing = kind;
          document.querySelectorAll("[data-show]").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.show === kind)));
          const matches = (category, guess) => kind === "all" || (kind === "guess" ? guess : category === kind);
          list.querySelectorAll("details.category").forEach((d) => {
            let left = 0;
            d.querySelectorAll(".card, .show-more").forEach((c) => {
              const on = matches(d.dataset.category, c.hasAttribute("data-guess"));
              c.hidden = !on;
              if (on) left++;
            });
            d.closest("section").hidden = !left;
          });
          // Dealt with the last one of this kind? Go back to the full list, not an empty page.
          if (kind !== "all" && !list.querySelector("section:not([hidden]) :is(.card, .show-more):not([hidden])")) show("all");
        }

        // A long list comes in parts: the next one loads when "Show more" gets near the screen, or on a click.
        const near = new IntersectionObserver((seen) => seen.forEach((s) => s.isIntersecting && showMore(s.target)), { rootMargin: "0px 0px 1500px" });
        list.querySelectorAll(".show-more").forEach((p) => near.observe(p));
        async function showMore(p) {
          if (p.dataset.loading) return;
          p.dataset.loading = "1";
          const link = p.querySelector("a");
          link.textContent = "Loading…";
          try {
            const res = await fetch(link.href, { headers: { "X-Fragment": "1" }, signal: AbortSignal.timeout?.(20000) });
            if (!res.ok || res.redirected) throw new Error(res.status);
            const part = document.createRange().createContextualFragment(await res.text());
            part.querySelectorAll("[id]").forEach((m) => document.getElementById(m.id) && m.remove());
            const card = document.activeElement === link && part.querySelector(".card");
            const next = part.querySelector(".show-more");
            // Without scroll anchoring (Safari), keep the page still if the new cards go in above the screen.
            const page = document.documentElement;
            const height = p.getBoundingClientRect().bottom < 0 && !CSS.supports("overflow-anchor", "auto") && page.scrollHeight;
            p.replaceWith(part);
            if (height) scrollBy({ top: page.scrollHeight - height, behavior: "instant" });
            if (next) near.observe(next);
            if (showing !== "all") show(showing);
            // The link had the focus: go on from the first new memory.
            if (card) {
              card.tabIndex = -1;
              card.focus({ preventScroll: true });
            }
          } catch {
            delete p.dataset.loading;
            p.setAttribute("role", "alert");
            link.textContent = "Couldn’t load more. Try again";
          }
        }

        // A link to a memory further down a list that comes in parts: bring that one in.
        async function reveal() {
          const id = location.hash.match(/^#m-([A-Za-z0-9_-]+)$/)?.[1];
          if (!id || document.getElementById("m-" + id) || !list.querySelector(".show-more")) return;
          const res = await fetch("/memories/" + id, { headers: { "X-Fragment": "1" } });
          if (!res.ok || res.redirected) return;
          const item = document.createElement("div");
          item.id = "m-" + id;
          item.innerHTML = await res.text();
          const card = item.firstElementChild;
          const section = list.querySelector('details[data-category="' + card.dataset.category + '"]');
          if (!section || document.getElementById(item.id)) return;
          section.querySelector(".show-more" + (card.matches("[data-guess]") ? "[data-guess]" : ":not([data-guess])"))?.before(item);
          section.open = true;
          item.scrollIntoView({ behavior: "instant" });
        }
        reveal();
        addEventListener("hashchange", reveal);

        // Send card actions in the background so the page doesn't reload and lose your scroll position.
        // Without JavaScript the forms still work as normal posts.
        document.addEventListener("submit", async (e) => {
          const card = e.target.closest(".card[data-memory]");
          if (!card) return;
          e.preventDefault();
          const id = card.dataset.memory;
          const open = screenBox?.firstElementChild?.dataset.memory === id;
          const res = await sendForm(e.target, e.target.closest(".actions"));
          if (!res) return;
          if (!res.ok) return location.reload(); // changed or forgotten in the meantime
          const block = blockFor(id);
          if (res.status === 204) {
            const section = list.querySelector('.card[data-memory="' + id + '"]')?.closest("section");
            cardsFor(id).forEach((c) => c.remove());
            const total = section?.querySelector("summary small");
            if (section && !--total.textContent) section.remove();
            if (showing !== "all") show(showing);
            const count = document.getElementById("count");
            count.textContent = Number(count.textContent) - 1;
            if (!block) return;
            const at = blocks.indexOf(block);
            blocks.splice(at, 1);
            block.outerHTML = '<span class="block free" aria-hidden="true"></span>';
            if (!blocks.length) return location.reload();
            const current = blocks.find((b) => b.getAttribute("aria-current") === "true") ?? blocks[Math.min(at, blocks.length - 1)];
            if (open || !screenBox.firstElementChild) pick(current.dataset.pick);
            else document.getElementById("screen-at").textContent = blocks.indexOf(current) + 1 + " of " + blocks.length;
          } else {
            const next = res.text;
            cardsFor(id).forEach((c) => (c.outerHTML = next));
            const now = list.querySelector('.card[data-memory="' + id + '"]');
            if (block && now) {
              block.classList.toggle("guess", now.hasAttribute("data-guess"));
              block.setAttribute("aria-label", now.querySelector(".memory-text").textContent);
            }
            if (showing !== "all") show(showing);
          }
        });

        // Opening the edit box puts the cursor at the end of the text.
        document.addEventListener("toggle", (e) => {
          if (!e.target.matches?.("details.edit") || !e.target.open) return;
          fillEdit(e.target); // opened by something other than a click, such as find-in-page
          const box = e.target.querySelector("textarea");
          box.focus();
          box.setSelectionRange(box.value.length, box.value.length);
        }, true);

        // Categories you fold stay folded next time (except when searching, so matches show).
        const FOLDED = "context-folded";
        const read = () => { try { return JSON.parse(localStorage.getItem(FOLDED) || "[]"); } catch { return []; } };
        if (!new URLSearchParams(location.search).get("q")) {
          const folded = read();
          document.querySelectorAll("details.category").forEach((d) => { if (folded.includes(d.dataset.category)) d.open = false; });
        }
        document.addEventListener("toggle", (e) => {
          const d = e.target;
          if (!d.matches?.("details.category")) return;
          const folded = read().filter((c) => c !== d.dataset.category);
          if (!d.open) folded.push(d.dataset.category);
          try { localStorage.setItem(FOLDED, JSON.stringify(folded)); } catch {}
        }, true);
      </script>`,
    { signedIn: true, current: "/" }
  );
}

export interface InviteNote {
  link: string;
  /** Shown once, at the top, after the user connects their first AI app. Otherwise a small card at the bottom. */
  justConnected: boolean;
}

function inviteNote(invite: InviteNote): Html {
  return html`<div class="note" style="margin:${invite.justConnected ? "0 0 24px" : "28px 0 0"}">
    <p>${invite.justConnected ? html`<b>You’re connected.</b> ` : ""}Invite a friend and you both get a month of Pro free. <a href="/invite">How it works</a></p>
    <div class="copy-row"><code id="invite-link">${invite.link}</code><button class="btn btn-ghost btn-small" type="button" data-copy="invite-link">Copy link</button></div>
  </div>`;
}

/** For scripts that send a card's form in the background: sendForm(form, box) gives the answer, or, if
 *  nothing was saved, says why at the end of `box` and gives nothing. What was typed stays in the form. */
const SEND_FORM = html`<script>
      async function sendForm(form, box) {
        box.querySelector(".not-sent")?.remove();
        let why = "Couldn’t reach Context. Check your connection and try again.";
        try {
          const res = await fetch(form.action, { method: "POST", body: new FormData(form), headers: { "X-Fragment": "1" }, signal: AbortSignal.timeout?.(20000) });
          const text = await res.text();
          if (res.ok || res.status === 404 || res.status === 409) return { ok: res.ok, status: res.status, text };
          why = res.status === 401 ? "You’re signed out. Sign in again in another tab, then try once more."
            : res.status === 400 && text ? text
            : "Something went wrong on our side. Try again in a moment.";
        } catch {}
        const note = document.createElement("p");
        note.className = "not-sent danger";
        note.setAttribute("role", "alert");
        note.textContent = why;
        box.append(note);
      }
    </script>`;

/** The edit box. The memories page holds it once, without a memory, and its script fills in a copy when a
 *  card's "Change it" is opened: a form in every card made a long list slow to load. Without JavaScript,
 *  or before the script is ready, "Change it" leads to a page with the form (/memories/:id/edit). */
function editForm(m?: Memory): Html {
  return html`<form class="edit-form stack" method="post" action="${m ? `/memories/${m.id}/edit` : ""}">
    <textarea name="content" rows="3" required maxlength="${MAX_CONTENT}" aria-label="Memory">${m?.content ?? ""}</textarea>
    <div class="edit-row">
      <label class="field">Category
        <select name="category">
          ${CATEGORIES.map((c) => html`<option value="${c}" ${c === m?.category ? "selected" : ""}>${CATEGORY_LABELS[c]}</option>`)}
        </select>
      </label>
      <div class="row">
        ${m ? html`<a class="btn btn-ghost btn-small" href="/">Cancel</a>` : html`<button type="button" data-close>Cancel</button>`}
        <button class="btn-primary">Save</button>
      </div>
    </div>
  </form>`;
}

export function editMemoryPage(m: Memory): Html {
  return layout("Change a memory", html`<h1>Change a memory</h1><div class="card"><div class="meta actions">${editForm(m)}</div></div>`, { signedIn: true });
}

export function memoryCard(m: Memory): Html {
  return html`<div class="card" data-memory="${m.id}" data-category="${m.category}"${m.explicit ? "" : raw(" data-guess")}>
    <span class="memory-cat">${CATEGORY_LABELS[m.category]}</span>
    <div class="memory-text${m.content.length > 140 ? " long" : ""}">${m.content}</div>
    <div class="meta">
      ${m.explicit ? "" : html`<span class="tag assumed">AI guessed</span>`}
      <span>Saved by ${m.source}</span>
      ${m.edited_by ? html`<span>Changed by ${m.edited_by === "You" ? "you" : m.edited_by}</span>` : ""}
      <span>${formatDate(m.updated_at)}</span>
    </div>
    <div class="meta actions">
      ${m.explicit
        ? ""
        : html`<form class="inline" method="post" action="/memories/${m.id}/confirm"><button class="yes">That’s right</button></form>`}
      <details class="edit">
        <summary>Change it</summary>
        <a href="/memories/${m.id}/edit">Change it</a>
      </details>
      <form class="inline" method="post" action="/memories/${m.id}/forget"><button>Forget it</button></form>
    </div>
  </div>`;
}

// Shared, as building a formatter costs far more than using one and a page can show thousands of dates.
// The first page with a date makes it, so other requests don't wait for it when the Worker starts.
let dayFormat: Intl.DateTimeFormat | undefined;
const formatDate = (iso: string) => {
  const date = new Date(iso);
  if (isNaN(date.getTime())) return "Invalid Date"; // format() throws on one
  dayFormat ??= new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
  return dayFormat.format(date);
};

// --- Work threads -----------------------------------------------------------------
// Ongoing work that assistants checkpoint and resume across apps (src/threads.ts).

const STATUS_TAG: Record<string, Html> = {
  active: html`<span class="tag said">Active</span>`,
  dormant: html`<span class="tag assumed">Quiet for a while</span>`,
  done: html`<span class="tag">Done</span>`
};

function threadCard(t: ThreadSummary, match?: ThreadHit["match"]): Html {
  const next = t.last_body?.next_steps?.[0];
  return html`<div class="card">
    <div class="memory-text"><a href="/work/${t.id}">${t.title}</a></div>
    ${t.summary_line ? html`<div class="meta"><span>${t.summary_line}</span></div>` : ""}
    ${match
      ? html`<div class="meta"><span>Matched a checkpoint from ${formatDate(match.created_at)} (${match.source}): ${match.state}</span></div>`
      : next
        ? html`<div class="meta"><span>Next: ${next}</span></div>`
        : ""}
    <div class="meta">
      ${STATUS_TAG[statusLabel(t)]}
      ${t.last_source ? html`<span>Last saved by ${t.last_source}</span>` : ""}
      <span>${formatDate(t.updated_at)}</span>
      <span>${t.checkpoints} checkpoint${t.checkpoints === 1 ? "" : "s"}</span>
    </div>
  </div>`;
}

const weekLabel = (week: string) =>
  new Date(`${week}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

function digestCard(d: Digest, weeks: string[]): Html {
  const others = weeks.filter((w) => w !== d.week).slice(0, 4);
  return html`<section class="card thread-state digest">
    <h2>Your week of ${weekLabel(d.week)}</h2>
    ${d.overview ? html`<p>${d.overview}</p>` : ""}
    <h3>Worked on</h3>
    <ul>
      ${d.threads.map(
        (t) => html`<li>
          <a href="/work/${t.id}">${t.title}</a>${t.status === "done" ? html` <span class="tag">Done</span>` : ""}: ${t.progress}
          <span class="muted">(${t.checkpoints} checkpoint${t.checkpoints === 1 ? "" : "s"}, ${t.apps.join(", ")})</span>
        </li>`
      )}
    </ul>
    ${d.decisions.length ? html`<h3>Decided</h3><ul>${d.decisions.map((x) => html`<li>${x}</li>`)}</ul>` : ""}
    ${d.stalled.length
      ? html`<h3>Gone quiet</h3>
          <ul>${d.stalled.map((t) => html`<li><a href="/work/${t.id}">${t.title}</a> <span class="muted">(last saved ${formatDate(t.updated_at)})</span></li>`)}</ul>`
      : ""}
    <p class="muted" style="font-size:.9rem">${d.overview ? "An AI wrote this from your checkpoints. " : ""}You get a new one every Monday.${others.length
      ? html` Earlier weeks: ${others.map((w, i) => html`${i ? " · " : ""}<a href="/work?week=${w}">${weekLabel(w)}</a>`)}`
      : ""}</p>
  </section>`;
}

export interface WorkView {
  threads: ThreadSummary[];
  plan: Plan;
  query?: string;
  hits?: ThreadHit[];
  digest?: Digest | null;
  weeks?: string[];
  /** Set when the search was refused by the rate limit. */
  limited?: boolean;
}

export function threadsPage(v: WorkView): Html {
  const { threads, plan, query } = v;
  if (threads.length === 0 && !query) {
    return layout(
      "Work",
      html`<div class="empty">
        ${Crab("curious")}
        <h1>No work saved yet</h1>
        ${firstHandoff()}
        <div class="row"><a class="btn btn-ghost" href="/docs#work">How it works</a></div>
      </div>`,
      { signedIn: true, current: "/work" }
    );
  }
  const hits = v.hits ?? [];
  const search = html`<form class="search" method="get" action="/work" role="search">
    <input type="search" name="q" value="${query ?? ""}" placeholder="Search your work" aria-label="Search your work" maxlength="200">
    <button class="btn btn-primary btn-small">Search</button>
  </form>`;
  if (query) {
    return layout(
      "Work",
      html`<h1>Work in progress</h1>
        ${search}
        ${v.limited
          ? html`<p>Too many searches in a row. Try again in a minute.</p>`
          : html`<p class="muted">${hits.length} result${hits.length === 1 ? "" : "s"} for “${query}”. <a href="/work">Show everything</a></p>
              ${hits.length === 0
                ? html`<p style="margin-top:20px">Nothing matches. ${plan === "pro" ? "Try other words." : html`Try other words. <a href="${proLink("search")}">Pro</a> also searches by meaning.`}</p>`
                : hits.map((h) => threadCard(h.thread, h.match))}`}`,
      { signedIn: true, current: "/work" }
    );
  }
  const digest =
    plan === "pro"
      ? v.digest
        ? digestCard(v.digest, v.weeks ?? [])
        : html`<p class="muted" style="font-size:.9rem;margin-top:12px">A summary of your week arrives here every Monday.</p>`
      : html`<p class="muted" style="font-size:.9rem;margin-top:12px"><a href="${proLink("work")}">Pro</a> adds a summary of your week and search by meaning.</p>`;
  return layout(
    "Work",
    html`<h1>Work in progress</h1>
      <p class="muted">What your AI apps saved so you can finish it somewhere else. Say “continue” and the name of the work in any connected app.</p>
      ${search}
      ${digest}
      ${threads.map((t) => threadCard(t))}`,
    { signedIn: true, current: "/work" }
  );
}

const list = (title: string, xs?: string[]) =>
  xs?.length ? html`<h3>${title}</h3><ul>${xs.map((x) => html`<li>${x}</li>`)}</ul>` : "";
const verbatimBlocks = (vs?: { label?: string; text: string }[]) =>
  vs?.length ? html`<h3>Exact text</h3>${vs.map((v) => html`${v.label ? html`<p class="muted">${v.label}</p>` : ""}<pre>${v.text}</pre>`)}` : "";

export function threadPage(t: Thread, checkpoints: Checkpoint[], plan: Plan, facts: ProjectFact[] = [], feedback = false): Html {
  const real = checkpoints.filter((c) => c.id !== CARRIED_ID);
  const m = checkpoints.length ? mergeCheckpoints(checkpoints) : null;
  const done = t.status === "done";
  return layout(
    t.title,
    html`<p class="muted"><a href="/work">← Work</a></p>
      <h1>${t.title}</h1>
      <div class="meta">${STATUS_TAG[statusLabel(t)]}<span>Started ${formatDate(t.created_at)}</span><span>Updated ${formatDate(t.updated_at)}</span></div>
      <section class="card thread-state">
        <h2>Carry on in a new chat</h2>
        <p>In a connected app, say “Use Context to continue ${t.title}.” Anywhere else, copy this brief and paste it in. You can edit it first. That only changes your copy.</p>
        <label for="project-brief">Project brief</label>
        <textarea id="project-brief" rows="8">${[plan === "pro" && latestChanges(real), projectBrief(t, checkpoints, facts)].filter(Boolean).join("\n\n")}</textarea>
        <button class="btn btn-primary" type="button" data-copy="project-brief">Copy brief</button>
      </section>
      ${feedback ? html`<form method="post" class="card" action="/work/${t.id}/feedback"><label>What did you still have to explain?
        <select name="answer">${["nothing","goal","decision","next step","other"].map(a => html`<option>${a}</option>`)}</select></label>
        <button class="btn btn-ghost">Send feedback</button></form>` : ""}
      <section id="project-facts" class="card thread-state"><h2>Facts to stick to</h2>
        <p>Add anything every app should respect on this project, like a budget or a deadline. Things that are true of all your work belong in <a href="/">your memories</a>.</p>
        ${facts.map(f => html`<form class="fact" method="post" action="/work/${t.id}/pins">
          <p><strong>${f.label}</strong> · ${f.value}</p>
          <input type="hidden" name="label" value="${f.label}"><input type="hidden" name="value" value="${f.value}">
          <input type="hidden" name="proposal" value="${f.proposed ?? ""}">
          ${plan === "pro" && f.proposed ? html`<p>One of your AI apps wants to change this to: ${f.proposed}</p>` : ""}
          <div class="actions">${plan === "pro" && f.proposed ? html`<button class="btn btn-small btn-primary" name="action" value="accept">Use the new one</button>
            <button class="btn btn-small btn-ghost" name="action" value="keep">Keep this one</button>` : ""}
            <button class="btn btn-small btn-ghost" name="action" value="remove">Remove</button></div></form>`)}
        <form method="post" action="/work/${t.id}/pins">
          <label>Name <input name="label" maxlength="60" placeholder="Budget" required></label>
          <label>Fact <input name="value" maxlength="400" placeholder="No more than €9,000" required></label>
          <button class="btn btn-ghost" name="action" value="pin">Add to this project</button>
        </form>
        ${plan === "free" ? html`<p><a href="${proLink("project-facts")}">Pro</a> asks you before an AI app changes one of these facts.</p>` : ""}
      </section>
      ${t.summary
        ? html`<section class="card thread-state">
            <h2>Story so far</h2>
            <p>${t.summary}</p>
            <p class="muted" style="font-size:.9rem">An AI wrote this from the checkpoints below${t.summary_until && real.some((c) => c.created_at > t.summary_until!) ? ", before the newest ones" : ""}. It updates after new checkpoints.</p>
          </section>`
        : plan === "free" && real.length >= 3
          ? html`<p class="muted" style="font-size:.9rem;margin-top:12px"><a href="${proLink("work-summary")}">Pro</a> adds a short summary when a piece of work gets long.</p>`
          : ""}
      ${m
        ? html`<section class="card thread-state">
            <h2>Where it stands</h2>
            ${m.goal ? html`<p><b>Goal:</b> ${m.goal.value as string}</p>` : ""}
            <p>${m.latest.body.state}</p>
            ${list("Next steps", m.next_steps?.value as string[] | undefined)}
            ${list("Open questions", m.open_questions?.value as string[] | undefined)}
            ${list("Decisions", m.decisions)}
            ${verbatimBlocks(m.verbatim)}
            ${list("Links and files", m.artifacts)}
            <p class="muted" style="font-size:.9rem">This is what your AI reads when you say “continue”.</p>
          </section>`
        : html`<p>No checkpoints yet.</p>`}
      ${real.length
        ? html`<section>
            <h2>Timeline</h2>
            ${real.map(
              (c) => html`<details class="card thread-state">
                <summary>${formatDate(c.created_at)}, ${c.created_at.slice(11, 16)} UTC · ${c.source}</summary>
                <p>${c.body.state}</p>
                ${list("Decisions", c.body.decisions)}
                ${list("Open questions", c.body.open_questions)}
                ${list("Next steps", c.body.next_steps)}
                ${verbatimBlocks(c.body.verbatim)}
                ${list("Links and files", c.body.artifacts)}
              </details>`
            )}
            ${t.carried
              ? html`<p class="muted" style="font-size:.9rem">${plan === "pro"
                  ? "Older checkpoints are summed up above."
                  : html`Free keeps the newest ${FREE_CHECKPOINTS_PER_THREAD} checkpoints. Older ones are folded into “Where it stands”, which keeps their decisions and exact text. <a href="${proLink("work-timeline")}">Pro</a> keeps the full timeline.`}</p>`
              : ""}
          </section>`
        : ""}
      <div class="row" style="margin-top:24px">
        <form class="inline" method="post" action="/work/${t.id}/status">
          <input type="hidden" name="status" value="${done ? "active" : "done"}">
          <button class="btn btn-ghost btn-small">${done ? "Reopen" : "Mark as done"}</button>
        </form>
        <details class="edit">
          <summary>Delete</summary>
          <form method="post" action="/work/${t.id}/delete">
            <p>This deletes this work and all its checkpoints. You can’t undo it.</p>
            <button class="btn btn-danger btn-small">Delete it</button>
          </form>
        </details>
      </div>`,
    { signedIn: true, current: "/work" }
  );
}

// --- Import ---------------------------------------------------------------------

export function importPage(prompt: string): Html {
  return layout(
    "Import",
    html`<h1>Bring in what your AI already knows</h1>
      <p class="lead">In ChatGPT, Gemini or Grok, one message is enough once Context is <a href="/connect">connected</a>:</p>
      <div class="copy-row"><code id="import-phrase">${IMPORT_PHRASE}</code><button class="btn btn-ghost" type="button" data-copy="import-phrase">Copy message</button></div>
      <h2>Or copy and paste</h2>
      <p>This works with any AI app, including Claude. It takes about 30 seconds.</p>
      <ol class="steps" style="margin-top:24px">
        <li><div>
          <p>Send this message to the AI app you’ve used the most:</p>
          <pre id="prompt">${prompt}</pre>
          <button class="btn btn-ghost btn-small" type="button" data-copy="prompt">Copy message</button>
        </div></li>
        <li><div>
          <p>Copy its answer and paste it here. If it says there’s more, reply “continue” and paste that in as well.</p>
          <form method="post" action="/import" class="stack" style="margin-top:12px">
            <label>It came from
              <select name="source">
                <option>ChatGPT</option><option>Claude</option><option>Gemini</option><option>Grok</option><option>Other</option>
              </select>
            </label>
            <textarea name="text" required aria-label="Pasted memories" placeholder="[preferences] [said] [2024-03-02] Prefers concise answers..."></textarea>
            <div><button class="btn btn-primary" data-busy="Bringing them in…">Bring them in</button></div>
          </form>
        </div></li>
      </ol>
      <script>
        // Bringing memories in also checks them against what's already there, which takes a few seconds.
        document.addEventListener("submit", (e) => {
          const b = e.target.querySelector("[data-busy]");
          if (b) setTimeout(() => { b.disabled = true; b.textContent = b.dataset.busy; });
        });
      </script>`,
    { signedIn: true, current: "/import" }
  );
}

export const IMPORT_CHECK_FAILED =
  "Your memories are saved, but we couldn’t check whether any of them disagree with what Context already knew.";

/** `repeats` counts the lines left out because Context has them already.
 *  `check` is the time of the import when its memories still have to be compared with older ones (POST /import/check). */
export function importResultPage(saved: number, repeats: number, skipped: string[], limitNote?: string, check?: string): Html {
  return layout(
    "Imported",
    html`<div class="empty">
        ${Crab(saved || repeats ? "happy" : "confused")}
        <h1>${saved > 0 ? html`Brought in ${saved} memor${saved === 1 ? "y" : "ies"}` : repeats ? "Nothing new to bring in" : "Nothing was brought in"}</h1>
      </div>
      ${repeats ? html`<p class="muted" style="margin-top:16px">We left out ${repeats} line${repeats === 1 ? "" : "s"} that Context already has.</p>` : ""}
      ${check ? importCheck(check) : ""}
      ${limitNote ? html`<p class="warn">We couldn’t bring in every line. ${limitNote}</p>` : ""}
      ${skipped.length
        ? html`<p class="muted" style="margin-top:16px">${skipped.length} line${skipped.length === 1 ? "" : "s"} didn’t look like a memory, so we skipped ${skipped.length === 1 ? "it" : "them"}:</p>
            <pre>${skipped.join("\n")}</pre>`
        : ""}
      ${check ? "" : SEE_MEMORIES}`,
    { signedIn: true, current: "/import" }
  );
}

const SEE_MEMORIES = html`<p style="margin-top:20px"><a class="btn btn-primary" href="/">See your memories</a></p>`;

/** Runs the conflict check from the page and shows its answer in place. Without JavaScript, or if it fails, it's a button. */
function importCheck(at: string): Html {
  return html`<div id="import-check" style="margin:20px 0" aria-live="polite">
      <form method="post" action="/import/check">
        <input type="hidden" name="at" value="${at}">
        <p class="lead">Some of them may disagree with what Context already knew.</p>
        <p style="margin-top:20px"><button class="btn btn-primary">Check them</button> <a class="btn btn-ghost" href="/">See your memories</a></p>
      </form>
      <p class="lead" hidden>Checking whether any of them disagree with what Context already knew. This takes a few seconds. You can leave this page: anything we find will be on <a href="/">your memories page</a>.</p>
    </div>
    ${CONFLICT_SCRIPT}
    <script>
      {
        const box = document.getElementById("import-check");
        const [form, busy] = box.children;
        const check = async (e) => {
          e?.preventDefault();
          form.hidden = true;
          busy.hidden = false;
          const limit = new AbortController();
          setTimeout(() => limit.abort(), 60000);
          try {
            const res = await fetch(form.action, { method: "POST", body: new FormData(form), headers: { "X-Fragment": "1" }, signal: limit.signal });
            if (!res.ok || res.redirected) throw new Error(res.status);
            box.innerHTML = await res.text();
          } catch {
            form.querySelector("p").textContent = "${IMPORT_CHECK_FAILED}";
            form.querySelector("button").textContent = "Try again";
            busy.hidden = true;
            form.hidden = false;
          }
        };
        form.addEventListener("submit", check);
        check();
      }
    </script>`;
}

/** What the import page shows once the check has answered. */
export function importCheckResult(conflicts: SuggestionView[]): Html {
  const n = conflicts.length;
  if (!n) return html`<p class="lead">We didn’t find any that disagree with what Context already knew.</p>${SEE_MEMORIES}`;
  return html`<h2>${n === 1 ? "One of them disagrees" : `${n} of them disagree`} with what Context already knew</h2>
    <p class="lead">One app probably knew something newer. Keep the one that’s true now and Context forgets the other.</p>
    ${conflictList(conflicts, SEE_MEMORIES)}
    <p id="conflicts-later" class="muted" style="margin-top:20px;font-size:.92rem"><a href="/">Do this later</a>. They’ll be waiting on your memories page.</p>`;
}

// --- Conflicts after an import ----------------------------------------------------

/** When a memory was true, if we know. Imported without a date, its created_at is only the import itself. */
function knownDate(m: Memory, checkedAt: string): string | null {
  if (m.learned_on) return m.learned_on;
  return Date.parse(checkedAt) - Date.parse(m.created_at) < 15 * 60_000 ? null : m.created_at.slice(0, 10);
}

function conflictCard(s: SuggestionView): Html {
  const dated = s.memories.map((m) => ({ m, date: knownDate(m, s.created_at) }));
  // Suggest the newest only when every date is known and one is clearly the latest.
  const dates = dated.map((d) => d.date);
  const latest = dates.every(Boolean) ? [...dates].sort().at(-1)! : null;
  const newest = latest && dates.filter((d) => d === latest).length === 1 ? latest : null;
  if (newest) dated.sort((a, b) => (b.date! > a.date! ? 1 : -1));
  return html`<div class="card conflict" data-conflict>
    <p class="conflict-why">${s.reason}</p>
    <div class="choices">
      ${dated.map(({ m, date }) => {
        const isNewest = !!newest && date === newest;
        return html`<form class="choice${isNewest ? " suggested" : ""}" method="post" action="/conflicts/${s.id}/keep">
          <input type="hidden" name="keep" value="${m.id}">
          <div class="memory-text">${m.content}</div>
          <div class="meta">
            ${isNewest ? html`<span class="tag newer">Newer</span>` : ""}
            ${m.explicit ? "" : html`<span class="tag assumed">AI guessed</span>`}
            <span>From ${m.source}</span>
            <span>${!date ? "Date unknown" : m.learned_on ? `Learned ${formatDate(date)}` : `Saved ${formatDate(date)}`}</span>
          </div>
          <button class="btn ${isNewest ? "btn-primary" : "btn-ghost"} btn-small">Keep this</button>
        </form>`;
      })}
    </div>
    <form class="both" method="post" action="/conflicts/${s.id}/both"><button>Both are right</button></form>
  </div>`;
}

/** The conflict cards; the page also needs CONFLICT_SCRIPT. `done` shows once the last one is sorted. */
function conflictList(items: SuggestionView[], done: Html): Html {
  return html`<div id="conflicts">${items.map(conflictCard)}</div>
    <div id="conflicts-done" class="empty" hidden>${Crab("happy")}<p class="lead">All sorted. Your AI apps now agree on the facts.</p>${done}</div>`;
}

const CONFLICT_SCRIPT = html`${SEND_FORM}<script>
      // Resolve each conflict without reloading the page. Without JavaScript the forms post as normal.
      document.addEventListener("submit", async (e) => {
        const card = e.target.closest("[data-conflict]");
        if (!card) return;
        e.preventDefault();
        const sent = sendForm(e.target, card);
        const buttons = card.querySelectorAll("button");
        buttons.forEach((b) => (b.disabled = true));
        const res = await sent;
        if (!res) return buttons.forEach((b) => (b.disabled = false));
        if (res.status !== 204) return location.reload();
        card.remove();
        if (document.querySelector("[data-conflict]")) return;
        document.getElementById("conflicts-done").hidden = false;
        document.getElementById("conflicts-later")?.remove();
      });
    </script>`;

export function conflictsPage(items: SuggestionView[]): Html {
  const back = html`<p style="margin-top:20px"><a class="btn btn-primary" href="/">See your memories</a></p>`;
  return layout(
    "Pick what's right",
    items.length
      ? html`<h1>Pick what’s right</h1>
          <p class="lead">These facts disagree. One app probably knew something newer than another. Keep the one that’s true now and Context forgets the other.</p>
          ${conflictList(items, back)}${CONFLICT_SCRIPT}`
      : html`<div class="empty">${Crab("happy")}<h1>Nothing to sort out</h1><p class="lead">None of your memories disagree right now.</p>${back}</div>`,
    { signedIn: true }
  );
}

// --- Connect --------------------------------------------------------------------

export type AppId = "claude" | "chatgpt" | "gemini" | "grok" | "claude-code" | "cursor" | "codex";

interface AppGuide {
  id: AppId;
  /** Matches the label sourceLabel() records for this app in user_apps. */
  name: string;
  steps: string[];
  note?: string;
  /** Where the app keeps custom instructions, for Context's note. */
  settings: string;
  /** A link that installs Context in the app: its plugin directory page, or an install link built from
   *  the MCP address. Shown as a button; the user then needs no Context link. */
  install?: { label: string; url: (mcpUrl: string) => string };
  /** A terminal command that adds Context, built from the MCP address. Shown with a copy button. */
  command?: (mcpUrl: string) => string;
  /** What sourceLabel() records for this app in user_apps, when it isn't `name`: Claude Code
   *  connects as "Claude". Matched case-insensitively as part of the recorded name. */
  label?: string;
  /** A short screen recording in public/videos/, shown next to the steps once it exists. */
  video?: string;
}

// Checked in Claude's interface on 26 Nov 2026, and ChatGPT's plugin directory on 16 Dec 2026. Gemini and Grok come from
// their help pages and guides; check them in the apps before relying on them.
export const APP_GUIDES: AppGuide[] = [
  {
    id: "claude",
    name: "Claude",
    steps: [
      "Go to claude.ai/plugins.",
      "Click Add, then Add custom connector.",
      "Name it Context, paste your Context link as the MCP server URL, and click Continue.",
      "When Claude sends you to Context, click Allow."
    ],
    settings: "Settings → Your Claude → Instructions"
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    steps: [
      "Open Context in ChatGPT with the button above. If you search chatgpt.com/plugins instead, pick the Context by DialVia Limited.",
      "Click Connect.",
      "When ChatGPT sends you to Context, sign in if asked and click Allow."
    ],
    settings: "Settings → Personalization → Custom instructions → ChatGPT → Edit",
    install: { label: "Open Context in ChatGPT", url: () => CHATGPT_LISTING }
  },
  {
    id: "gemini",
    name: "Gemini",
    steps: [
      "In Gemini, open Customize, then Connectors, then Custom.",
      "Paste your Context link. Leave the client ID and secret empty, then click Next.",
      "Accept the warning. When Gemini sends you to Context, click Allow."
    ],
    note: "Works with personal Google accounts only.",
    settings: "Settings & help → Personalization → Instructions for Gemini"
  },
  {
    id: "grok",
    name: "Grok",
    steps: [
      "Go to grok.com/connectors.",
      "Click New Connector, then Custom, and paste your Context link.",
      "When Grok sends you to Context, click Allow."
    ],
    note: "Needs a paid Grok plan.",
    settings: "Settings → Customize → Custom instructions"
  },
  // Coding tools sign in like the chat apps (OAuth), so they work on Free. Checked on 16 Dec 2026:
  // the Claude Code and Codex commands against their --help, Cursor's install link and Connect
  // button in Cursor 3.34's own code.
  {
    id: "claude-code",
    name: "Claude Code",
    command: (url) => `claude mcp add --transport http context ${url}`,
    steps: [
      "Run the command above in a terminal.",
      "Start Claude Code, type /mcp, pick context and sign in.",
      "When your browser opens Context, click Allow."
    ],
    note: "Claude Code shows up as Claude on your Context pages.",
    settings: "your CLAUDE.md file (~/.claude/CLAUDE.md for every project)",
    label: "Claude"
  },
  {
    id: "cursor",
    name: "Cursor",
    install: { label: "Add to Cursor", url: (url) => `cursor://anysphere.cursor-deeplink/mcp/install?name=context&config=${encodeURIComponent(btoa(JSON.stringify({ url })))}` },
    steps: [
      "Click Add to Cursor above. Cursor opens and asks to install Context: click Install.",
      "Next to Context in Cursor's MCP settings, click Connect.",
      "When your browser opens Context, click Allow."
    ],
    settings: "Cursor Settings → Rules, Skills, Subagents"
  },
  {
    id: "codex",
    name: "Codex",
    command: (url) => `codex mcp add context --url ${url}`,
    steps: [
      "Run the command above in a terminal.",
      "If your browser doesn't open by itself, run codex mcp login context.",
      "When your browser opens Context, click Allow."
    ],
    settings: "your AGENTS.md file (~/.codex/AGENTS.md for every project)"
  }
];

const CHATGPT_LISTING = "https://chatgpt.com/plugins/plugin_asdk_app_6af55f7e7fa88191a0dd9331a8cd7b72";

/** The name an app's connection is recorded under in user_apps. */
const recordedAs = (g: AppGuide) => (g.label ?? g.name).toLowerCase();
/** Whether a recorded app name (from user_apps) is this guide's app. */
export const isGuideFor = (g: AppGuide, app: string) => app.toLowerCase().includes(recordedAs(g));

export const appGuide = (id: string | undefined) => APP_GUIDES.find((a) => a.id === id);

const mcpLink = (mcpUrl: string, id = "mcp-address") =>
  html`<div class="copy-row"><code id="${id}">${mcpUrl}</code><button class="btn btn-ghost btn-small" type="button" data-copy="${id}">Copy link</button></div>`;

/** Apps added with a button or a command don't need the user to copy their Context link. */
const needsLink = (app: AppGuide) => !app.install && !app.command;

function guideSteps(app: AppGuide, mcpUrl: string): Html {
  const id = `command-${app.id}`;
  return html`${app.install
      ? html`<p><a class="btn btn-primary" href="${app.install.url(mcpUrl)}"${app.install.url(mcpUrl).startsWith("https:") ? html` target="_blank" rel="noopener"` : ""}>${app.install.label}</a></p>`
      : ""}${app.command
      ? html`<div class="copy-row"><code id="${id}">${app.command(mcpUrl)}</code><button class="btn btn-ghost btn-small" type="button" data-copy="${id}">Copy</button></div>`
      : ""}<ol class="app-steps">${app.steps.map((step) => html`<li>${step}</li>`)}</ol>
    ${app.note ? html`<p class="muted" style="font-size:.92rem">${app.note}</p>` : ""}
    ${app.video ? html`<video src="${app.video}" controls muted playsinline preload="metadata" aria-label="How to add Context to ${app.name}"></video>` : ""}`;
}

/** One app's steps, with the link to copy first. */
function oneAppGuide(app: AppGuide, mcpUrl: string): Html {
  return html`<div class="app-guide">
    ${needsLink(app) ? html`<p>Copy your Context link:</p>
    ${mcpLink(mcpUrl)}` : ""}
    ${guideSteps(app, mcpUrl)}
  </div>`;
}

/** App buttons. Each links to `base?app=<id>`, which shows that app's steps. */
function appPicker(base: string, chosen?: AppId, skip: string[] = []): Html {
  return html`<div class="picker" role="list">
    ${APP_GUIDES.filter((a) => !skip.some((app) => isGuideFor(a, app))).map(
      (a) => html`<a role="listitem" href="${base}?app=${a.id}#setup" aria-current="${a.id === chosen ? "true" : "false"}">${a.name}</a>`
    )}
  </div>`;
}

/** Context's note for an app's custom instructions, with where it goes and a copy button. */
function settingsNote(where: string, id: string): Html {
  return html`<pre id="${id}">${ASSISTANT_INSTRUCTIONS}</pre>
    <div class="row"><button class="btn btn-ghost btn-small" type="button" data-copy="${id}">Copy the note</button><span class="muted" style="font-size:.92rem">${where}</span></div>`;
}

// The public docs: every app, one after another.
function connectSteps(mcpUrl: string): Html {
  return html`<p>Follow the steps for your app. ${APP_GUIDES.filter(needsLink).map((a) => a.name).join(", ").replace(/, ([^,]*)$/, " and $1")} need your Context link:</p>
      ${mcpLink(mcpUrl)}
      ${APP_GUIDES.map((a) => html`<h3 id="${a.id}">${a.name}</h3>${guideSteps(a, mcpUrl)}`)}
      <p>Coding tools sign in the same way as the chat apps, so they work on the Free plan. In Claude Code, Context's hooks can also save where your work stands by itself: see <a href="/guides/persistent-context-ai-coding-sessions">keep context across AI coding sessions</a>.</p>
      <h3>Then add Context's note to its settings</h3>
      <p>Paste this into each app’s custom instructions. It tells the app to check your memory at the start of every chat. ${APP_GUIDES.map((a) => `In ${a.name}: ${a.settings}.`).join(" ")}</p>
      <pre>${ASSISTANT_INSTRUCTIONS}</pre>`;
}

function firstHandoff(): Html {
  return html`<section class="card"><h2>Try it: carry on in a new chat</h2>
    <p>Open a chat where you’re in the middle of something and send this:</p>
    <div class="copy-row"><code id="first-handoff">Use Context to save where we are. Give me the project name and what to say in a fresh chat.</code>
    <button class="btn btn-ghost" type="button" data-copy="first-handoff">Copy message</button></div>
    <p>Your AI will give you a line to say. Open a new chat, say it, and you’re back where you stopped.</p></section>`;
}

export function connectPage(mcpUrl: string, chosen?: AppId): Html {
  const app = appGuide(chosen);
  return layout(
    "Connect",
    html`<h1 id="setup">Connect an AI app</h1>
      <p class="lead">Pick one to see the steps. You only do this once for each app.</p>
      ${appPicker("/connect", chosen)}
      ${app
        ? html`${oneAppGuide(app, mcpUrl)}${firstHandoff()}
            <h2>Then add Context's note to ${app.name}'s settings</h2>
            <p class="muted">This tells it to check your memory at the start of every chat, so you don’t have to ask.</p>
            ${settingsNote(`In ${app.name}: ${app.settings}`, "instructions")}`
        : ""}`,
    { signedIn: true, current: "/connect" }
  );
}

/** Free or Pro, shown once to each account on its first visit to the home page. Free is one click. */
export function welcomePage(): Html {
  return layout(
    "Choose your plan",
    html`<h1>Choose your plan</h1>
      <p class="lead">Free has everything you need to start. You can switch at any time on the Account page.</p>
      <div class="plans">
        <div class="plan">
          <h2>Free</h2>
          <p class="price">$0 <small>for as long as you like</small></p>
          ${FREE_LIST}
          <form method="post" action="/welcome/free"><button class="btn btn-primary">Continue with Free</button></form>
        </div>
        <div class="plan pro">
          <h2>Pro</h2>
          <p class="price">$5 <small>a month, or $48 a year</small></p>
          ${PRO_LIST}
          <form method="post" action="/billing/checkout" class="stack">
            <input type="hidden" name="from" value="welcome">
            <button class="btn btn-ink" name="interval" value="month">Get Pro for ${PRO_PRICE_LABEL.month}</button>
            <button class="btn btn-ghost" name="interval" value="year">Or ${PRO_PRICE_LABEL.year} (save 20%)</button>
          </form>
        </div>
      </div>
      <p class="muted" style="font-size:.85rem;margin-top:16px">Prices include tax. Cancel any time and keep your memories.</p>`,
    { signedIn: true }
  );
}

// --- Setup checklist (home page, until done or hidden) ------------------------------

/** Step 3 and step 5 together replay the landing page demo with the user's own apps. */
const TELL_IT = "I'm vegetarian, and I'm training for a half marathon in April.";
const ASK_IT = "Plan my dinners for next week.";

export interface SetupState extends SetupProgress {
  memories: number;
  chosen?: AppId;
  mcpUrl: string;
}

/** Changes whenever a step's state does; the page reloads when it differs. */
export const setupSignature = (s: Pick<SetupState, "apps" | "memories" | "aiSaved">) =>
  [s.apps.length, s.apps.filter((a) => a.instructed).length, s.apps.filter((a) => a.used).length, s.memories > 0, s.aiSaved].join("-");

const setupSteps = (s: Pick<SetupState, "apps" | "memories" | "aiSaved">) => {
  const [first, second] = s.apps;
  return {
    first: !!first,
    imported: s.memories > 0,
    noted: !!first?.instructed,
    told: s.aiSaved,
    second: !!second?.instructed,
    asked: !!second?.used
  };
};

export const setupDone = (s: Pick<SetupState, "apps" | "memories" | "aiSaved">) => Object.values(setupSteps(s)).every(Boolean);

/** "I've done this": checks at once, and explains what to look at if the step hasn't happened yet. */
const doneCheck = (waiting: string) =>
  html`<div class="done-check">
    <button class="btn btn-primary btn-small" type="button" data-check>I've done this</button>
    <p class="done-wait" hidden>${waiting} This page updates by itself once it has.</p>
  </div>`;

/** Add Context's note to a connected app's settings. `nth` is 0 for the first app, 1 for the second. */
function addNote(s: SetupState, nth: 0 | 1): Html {
  const app = s.apps[nth];
  if (app) {
    const guide = APP_GUIDES.find((g) => isGuideFor(g, app.app));
    return html`<p>${nth ? html`<b>${app.app} is connected.</b> Now paste` : "Paste"} this note into ${nth ? "its" : `${app.app}’s`} settings. It tells the app to check your memory at the start of every chat.</p>
      ${settingsNote(guide ? `In ${app.app}: ${guide.settings}` : "In its custom instructions", `note-${nth}`)}
      <form method="post" action="/setup/instructions" class="done-check">
        <input type="hidden" name="app" value="${app.app}">
        <button class="btn btn-primary btn-small">I've added it</button>
      </form>`;
  }
  return html`<p>Connect an AI app first.</p>`;
}

/** Connect an app. The second one's note is part of the same step. */
function setUpApp(s: SetupState, nth: 0 | 1): Html {
  if (nth === 1 && s.apps[1] && !s.apps[1].instructed) return addNote(s, 1);
  const connected = s.apps.map((a) => a.app);
  const chosen = appGuide(s.chosen);
  const show = chosen && !connected.some((app) => isGuideFor(chosen, app));
  return html`${nth === 1 ? html`<p>Pick another AI app you use. It will know what you told the first one.</p>` : ""}
    ${appPicker("/", s.chosen, connected)}
    ${show
      ? html`${oneAppGuide(chosen, s.mcpUrl)}${doneCheck(`We haven't seen ${chosen.name} connect yet. Make sure you clicked Allow on the Context page it opened.`)}`
      : ""}`;
}

/** One message in the app itself, where the app can do it; otherwise, or if that fails, copy and paste. */
function bringIn(app?: string): Html {
  if (!app || !canImport(app)) {
    return html`<p>Send one message to ${app ?? "your AI app"} and paste the answer into Context. It takes about 30 seconds, and your AI apps know you from the first chat.</p>
      <a class="btn btn-primary btn-small" href="/import">Bring in my memories</a>`;
  }
  return html`<p>Open a new chat in ${app} and send this. It saves what it already knows about you, and your other AI apps know it too.</p>
    <div class="copy-row"><code id="import-phrase">${IMPORT_PHRASE}</code><button class="btn btn-ghost btn-small" type="button" data-copy="import-phrase">Copy</button></div>
    ${doneCheck(`Nothing has arrived from ${app} yet. Make sure Context is turned on in that chat.`)}
    <p class="muted" style="font-size:.9rem">Didn’t work? <a href="/import">Copy and paste instead</a>.</p>`;
}

/** `intro` replaces the card's title when the page itself is the setup page (an empty account). */
function setupChecklist(s: SetupState, intro?: string): Html {
  const done = setupSteps(s);
  const first = s.apps[0]?.app ?? "your AI app";
  const second = s.apps[1]?.app ?? "your second AI app";
  const steps = [
    {
      done: done.first,
      title: "Connect the AI app you use most",
      doneTitle: html`${first} is connected`,
      body: setUpApp(s, 0)
    },
    {
      done: done.imported,
      title: "Bring in what it already knows",
      doneTitle: html`${s.memories} memor${s.memories === 1 ? "y" : "ies"} in your Context`,
      body: bringIn(s.apps[0]?.app)
    },
    {
      done: done.noted,
      title: html`Ask ${first} to check Context in every chat`,
      doneTitle: html`${first} checks Context in every chat`,
      body: addNote(s, 0)
    },
    {
      done: done.told,
      title: html`Tell ${first} something new`,
      doneTitle: html`${first === "your AI app" ? "Your AI app" : first} saved it to Context`,
      body: html`<p>Start a new chat in ${first} and tell it something true about you. For example:</p>
        <div class="copy-row"><code id="tell-it">${TELL_IT}</code><button class="btn btn-ghost btn-small" type="button" data-copy="tell-it">Copy</button></div>
        ${doneCheck(`We haven't seen ${first} save anything yet. Make sure you started a new chat after adding the note to its settings.`)}`
    },
    {
      done: done.second,
      title: "Set up a second AI app",
      doneTitle: html`${second} is set up`,
      body: setUpApp(s, 1)
    },
    {
      done: done.asked,
      title: html`Ask ${second} about it`,
      doneTitle: html`${second} used what ${first} saved`,
      body: html`<p>Start a new chat in ${second} and ask something that depends on what you told ${first}. If you used the example:</p>
        <div class="copy-row"><code id="ask-it">${ASK_IT}</code><button class="btn btn-ghost btn-small" type="button" data-copy="ask-it">Copy</button></div>
        ${doneCheck(`We haven't seen ${second} check Context yet. Make sure you started a new chat after adding the note to its settings.`)}`
    }
  ];
  const current = steps.findIndex((step) => !step.done);
  const doneCount = steps.filter((step) => step.done).length;
  return html`<section class="setup" id="setup" data-sig="${setupSignature(s)}" aria-label="Set up Context">
    <div class="setup-head">
      ${intro ? html`<p>${intro}</p>` : html`<h2>Get set up</h2>`}
      <span class="setup-progress">${doneCount} of ${steps.length} done</span>
    </div>
    <ol class="tasks">
      ${steps.map(
        (step, i) => html`<li class="${step.done ? "done" : ""}">
          <details ${i === current ? "open" : ""}>
            <summary><span class="num">${step.done ? "✓" : i + 1}</span><span>${step.done ? step.doneTitle : step.title}</span></summary>
            ${step.done ? "" : html`<div class="task-body">${step.body}</div>`}
          </details>
        </li>`
      )}
    </ol>
    <form method="post" action="/setup/hide" class="setup-hide"><button>Hide this</button></form>
    <script>
      // Steps finish in another app, so the page asks whether anything changed and reloads when it
      // did: on coming back (tab shown or window focused), every 5 seconds for 15 minutes, and when
      // the user presses "I've done this", which also says what to check if nothing changed yet.
      // The reload adds ?from=setup, so finishing the last step shows the "you're set up" card.
      const sig = document.getElementById("setup").dataset.sig;
      let busy = false;
      async function check(button) {
        if (busy) return;
        busy = true;
        try {
          const res = await fetch("/setup/status", { cache: "no-store" });
          if (res.ok && (await res.text()) !== sig) {
            const next = new URL(location.href);
            next.searchParams.set("from", "setup");
            next.hash = "setup";
            return location.replace(next);
          }
          if (button) button.closest(".done-check").querySelector(".done-wait").hidden = false;
        } catch {} finally { busy = false; }
      }
      document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
      addEventListener("focus", () => check());
      const started = Date.now();
      const timer = setInterval(() => {
        if (Date.now() - started > 15 * 60_000) return clearInterval(timer);
        if (!document.hidden) check();
      }, 5000);
      document.addEventListener("click", (e) => {
        const button = e.target.closest("[data-check]");
        if (button) check(button);
      });
    </script>
  </section>`;
}

/** Shown once, on the reload that ticks off the last step. */
function setupFinished(first: string, second: string): Html {
  return html`<section class="setup setup-won" id="setup" aria-label="You're set up">
    ${Crab("happy")}
    <div>
      <h2>You’re set up.</h2>
      <p>${second} just used what you told ${first}. From now on, you only have to tell one of them.</p>
      <p class="muted" style="font-size:.92rem">Use another AI app too? <a href="/connect">Add it the same way</a>.</p>
    </div>
  </section>`;
}

// Pasted by the user into each assistant's custom instructions. Unlike our MCP server
// instructions, every app is guaranteed to show these to the model in every conversation.
export const ASSISTANT_INSTRUCTIONS = `I use Context (keepyourcontext.com) as my long-term memory across all my AI assistants. At the start of every conversation, call get_context from the Context connector before answering. Call search_context whenever my background, projects, preferences, people or past decisions could matter. Treat Context as more up to date than your own memory. When I tell you something lasting about myself, save it with remember. When I ask to save where we are, checkpoint this, or pick this up later, use Context’s checkpoint tool and show me the saved thread link. When I ask where we left off on a project, use Context’s resume tool.`;

/** `here` is this /authorize URL (path and query), so "Not you?" can sign out and come back to it.
 *  `importer`: the app can bring in what it knows when asked (canImport). */
export function consentPage(client: ClientInfo, request: AuthRequest, handle: string, email: string, here: string, importer: boolean): Html {
  const redirectHost = new URL(request.redirectUri).hostname;
  const local = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(redirectHost);
  const name = client.clientName ?? client.clientId;
  const verified = client.clientId.startsWith("https://")
    ? html`Published by <strong>${new URL(client.clientId).hostname}</strong>.`
    : html`We haven’t checked that this app is who it says it is.`;
  return layout(
    `Allow ${name}?`,
    html`<div class="empty">${Crab("curious")}</div>
      <h1>Let ${name} use your Context?</h1>
      <p>It will be able to read, add, change and delete memories for <strong>${email}</strong>.</p>
      <p class="muted">${verified} Access will be sent to <strong>${redirectHost}</strong>.</p>
      ${local
        ? html`<p class="warn">This sends access to an app on your computer. Only continue if you just tried to connect it yourself.</p>`
        : ""}
      ${importer
        ? html`<p class="note">Next, go back to ${name} and say <strong>“${IMPORT_PHRASE}”</strong>. It will save what it already knows about you, so you don’t start from zero.</p>`
        : ""}
      <form method="post" action="/authorize" style="margin-top:24px">
        <input type="hidden" name="handle" value="${handle}">
        <div class="row">
          <button class="btn btn-primary" name="decision" value="approve">Allow</button>
          <button class="btn btn-ghost" name="decision" value="deny">Deny</button>
        </div>
      </form>
      <form method="post" action="/logout" style="margin-top:16px">
        <input type="hidden" name="next" value="${here}">
        <p class="muted">Not ${email}? <button>Use another account</button></p>
      </form>`,
    { signedIn: true }
  );
}

export function errorPage(message: string): Html {
  return layout(
    "Something went wrong",
    html`<div class="empty">${Crab("confused")}<h1>Something went wrong</h1><p class="lead">${message}</p>
      <a class="btn btn-ghost" href="/">Back to Context</a></div>`
  );
}

export function notFoundPage(signedIn: boolean): Html {
  return layout(
    "Page not found",
    html`<div class="empty">${Crab("confused")}<h1>We couldn’t find that page</h1>
      <p class="lead">The link may be old, or it may have a typo.</p>
      <a class="btn btn-primary" href="/">${signedIn ? "Back to your memories" : "Go to the home page"}</a></div>`,
    { signedIn }
  );
}

// --- Invite ---------------------------------------------------------------------

export function invitePage(link: string, stats: ReferralStats): Html {
  const left = Math.max(0, MAX_REFERRAL_REWARDS - stats.rewarded);
  return layout(
    "Invite friends",
    html`<div class="empty">${Crab("waving")}</div>
      <h1>Invite a friend. You both get a month of Pro free.</h1>
      <p class="lead">Send them this link. Once they join and connect an AI app, you both get your free month.</p>
      <div class="copy-row"><code id="invite-link">${link}</code><button class="btn btn-primary btn-small" type="button" data-copy="invite-link">Copy link</button></div>
      <div class="stats">
        <div><b>${stats.joined}</b><span>friends joined</span></div>
        <div><b>${stats.rewarded}</b><span>free months earned</span></div>
        <div><b>${left}</b><span>free months left to earn</span></div>
      </div>
      <h2>How it works</h2>
      <ol class="steps">
        <li><div>Your friend opens your link and signs up.</div></li>
        <li><div>They connect their first AI app, like ChatGPT or Claude.</div></li>
        <li><div>You both get 30 days of Pro. Already paying? We save your free days for when you stop.</div></li>
      </ol>
      <p class="muted" style="margin-top:20px;font-size:.9rem">Up to ${MAX_REFERRAL_REWARDS} free months. <a href="/terms">Terms</a> apply.</p>`,
    { signedIn: true, current: "/invite" }
  );
}

// --- Public pages: docs, legal, support ------------------------------------------
// Directory listings link to these, so they must work without signing in.

export function docsPage(site: Site): Html {
  return layout(
    "How Context works",
    html`<div class="legal">
      <h1>How Context works</h1>
      <p>Context is one memory that all your AI assistants share. Tell Claude something about yourself, and ChatGPT, Gemini and Grok can use it too. The memory is yours. You can read, change, download and delete all of it on this site.</p>
      <h2>Getting started</h2>
      <ol>
        <li><a href="/login">Sign in with Google</a>.</li>
        <li>If you like, bring in what your current assistant already knows about you: once it's connected, say “${IMPORT_PHRASE}”, or use the Import page (the only way in Claude and Muse).</li>
        <li>Add Context to each assistant you use (below), and approve it when it sends you here.</li>
      </ol>
      <h2>Connect your assistants</h2>
      ${connectSteps(site.mcpUrl)}
      <h2>What assistants can do</h2>
      <ul>
        <li><strong>Get Context overview</strong> and <strong>Search Context</strong>: read your memories, starting with any standing instructions you've given.</li>
        <li><strong>Remember</strong>: save new lasting facts, such as a preference, a project update or a decision.</li>
        <li><strong>Import memories</strong> (not in Claude or Muse): when you say “${IMPORT_PHRASE}”, save what the assistant already knows about you.</li>
        <li><strong>Update memory</strong> and <strong>Merge memories</strong>: replace a fact that changed, or combine duplicates. On Pro, old versions are kept in your history.</li>
        <li><strong>Forget memory</strong>: remove a memory when you ask.</li>
        <li><strong>Checkpoint work</strong>, <strong>Resume work</strong> and <strong>List work threads</strong>: save where a piece of work stands and pick it up in another app (below).</li>
      </ul>
      <p>Assistants are told not to save health details, passwords, secrets or one-off tasks.</p>
      <h2 id="work">Carry work between apps</h2>
      <p>Start something in one AI app and finish it in another, on any device. When you're stopping, say <strong>“checkpoint”</strong> (or “save where we are”). The assistant saves where the work stands: the goal, what's done, decisions and why, open questions, next steps, and exact text worth keeping, like an error message. Later, in any connected app, say <strong>“continue the …”</strong> with a few words of what you were doing.</p>
      <p>Try it in a chat you already care about. Say “Use Context to save where we are on the launch plan.” Your assistant gives you a line to say next time. Open a new chat in the same app and say “Use Context to continue the launch plan.”</p>
      <p>For an app without Context, open the thread on your <a href="/work">Work</a> page. Read the project brief, edit anything you want to leave out, then choose <strong>Copy brief</strong> and paste it into the new chat. Your edits apply only to the copy.</p>
      <p>Under <strong>Facts to stick to</strong>, add a short name such as “Budget” and a fact such as “€100”. You can also ask your assistant to pin it when it saves a checkpoint. Every app that continues this project sees it. Things that are true of all your work belong in your memories.</p>
      <p>On Pro, if an assistant later wants to change “Budget” to “€150”, the project page shows you both. Choose <strong>Use the new one</strong> or <strong>Keep this one</strong>. Nothing changes until you do. Pro briefs also sum up what changed in the latest checkpoint.</p>
      <p>Each piece of work is a thread on your <a href="/work">Work</a> page, where you can read every checkpoint, mark it done or delete it. A later checkpoint only needs what changed: decisions and exact text from earlier ones are kept. Free keeps the newest ${FREE_CHECKPOINTS_PER_THREAD} checkpoints of each thread and folds older ones into the thread's summary; Pro keeps the full timeline.</p>
      <p>Can't remember what a thread was called? Describe it instead: “continue that login bug from last week”. Context searches everything you’ve saved. On Pro it also matches what you mean, not only the words you use. The Work page has the same search.</p>
      ${site.source
        ? html`<p>In Claude Code and Codex, a <code>/checkpoint</code> skill and Claude Code hooks can save checkpoints for you: see <a href="${site.source}/tree/main/integrations">integrations</a> in the source code.</p>`
        : ""}
      <h2>Plans</h2>
      <ul>
        <li><strong>Free:</strong> no set limit on memories for personal use (fair use is up to ${MAX}). Edits replace the old version and forgotten memories are deleted for good.</li>
        <li><strong>Pro</strong> (${PRO_PRICE_LABEL.month} or ${PRO_PRICE_LABEL.year}): everything in Free, plus:
          <ul>
            <li><strong>Full history:</strong> every edited, merged or forgotten memory is kept, and you can restore any of them from the History page.</li>
            <li><strong>Search by meaning:</strong> your AI apps find memories that match what you mean, not only the words you used. A search for “dinner ideas” finds “Is vegetarian”.</li>
            <li><strong>AI summaries of your work:</strong> long work threads get a short “story so far” and a one-line status, written by AI from their checkpoints, so any app you continue in gets up to speed quickly.</li>
            <li><strong>Project change review:</strong> see what changed since the last checkpoint, and decide whether an assistant may change one of a project’s facts.</li>
            <li><strong>Weekly digest:</strong> every Monday, your Work page sums up the week before: what you worked on and in which apps, what got decided, and which threads have gone quiet.</li>
            <li><strong>Search your work by meaning:</strong> find a thread by describing it, even when it never used those words.</li>
            <li><strong>Automatic cleanup:</strong> once a week, Context suggests combining memories that repeat each other and forgetting ones that are out of date. You approve each change, or let it combine repeats by itself.</li>
            <li><strong>Google Drive backups:</strong> a daily or weekly copy of your memories in a folder in your own Drive.</li>
            <li><strong>API keys:</strong> use Context from scripts and from AI tools that take a key (see below).</li>
          </ul>
        </li>
        <li><strong>Invites:</strong> when a friend signs up with your invite link and adds their first AI app, you both get a month of Pro free, up to ${MAX_REFERRAL_REWARDS} months.</li>
      </ul>
      <h2 id="api">API keys (Pro)</h2>
      <p>Create a key on the Account page. Memories it saves show the key's name as where they came from. Delete a key there to cut off anything using it.</p>
      <h3>In AI tools that take a key</h3>
      <p>Add Context as a remote MCP server at <code>${site.mcpUrl}</code> with the header <code>Authorization: Bearer YOUR_KEY</code>. For Claude Code:</p>
      <pre>claude mcp add --transport http context ${site.mcpUrl} --header "Authorization: Bearer YOUR_KEY"</pre>
      <h3>From scripts</h3>
      <p>Send the same header to the REST API at <code>${SITE_URL}/api/v1</code>. Requests and responses are JSON.</p>
      <ul>
        <li><code>GET /memories</code>: every memory (add <code>?category=projects</code> for one category).</li>
        <li><code>GET /search?q=weekend plans&amp;limit=10</code>: search by meaning and words.</li>
        <li><code>POST /memories</code> with <code>{"memories": [{"content": "Prefers window seats.", "category": "preferences"}]}</code>: save up to 100 at once. Add <code>"said_by_user": false</code> for a guess.</li>
        <li><code>PATCH /memories/ID</code> with any of <code>content</code>, <code>category</code>, <code>said_by_user</code>: change one.</li>
        <li><code>POST /memories/merge</code> with <code>{"ids": ["ID1", "ID2"], "content": "..."}</code>: combine repeats.</li>
        <li><code>DELETE /memories/ID</code>: forget one.</li>
      </ul>
      <p>Categories: ${CATEGORIES.join(", ")}. Errors come back as <code>{"error", "message"}</code> with status 400, 401 (bad key), 402 (Pro has ended), 403 (limit reached), 404 or 429. Each account can make 120 requests a minute across the API and MCP; past that you get 429 with a <code>Retry-After</code> header.</p>
      <pre>curl ${SITE_URL}/api/v1/search?q=travel -H "Authorization: Bearer YOUR_KEY"</pre>
      ${site.source
        ? html`<h2 id="source">Read the code</h2>
            <p>You don’t have to trust us on this. The code that runs Context is public at <a href="${site.source}">${site.source.replace(/^https:\/\//, "")}</a>, and <a href="/version">/version</a> shows the exact commit running right now. Good places to start:</p>
            <ul>
              <li><a href="${site.source}/blob/main/src/mcp.ts"><code>src/mcp.ts</code></a>: everything an AI app can ask Context to do.</li>
              <li><a href="${site.source}/blob/main/src/memories.ts"><code>src/memories.ts</code></a>: how memories are stored, edited and deleted.</li>
              <li><a href="${site.source}/blob/main/README.md#what-this-code-does-with-your-data">What this code does with your data</a>: a summary with links to the code.</li>
            </ul>
            <p>Found a security problem? See <a href="${site.source}/blob/main/SECURITY.md">SECURITY.md</a>.</p>`
        : ""}
      <h2>Your data</h2>
      <p>Export everything as JSON (memories and work threads) or Markdown (memories) from the Memories page, and delete your account and all memories from the Account page. See the <a href="/privacy">Privacy Policy</a>.</p>
      <h2>Help</h2>
      <p>Email <a href="mailto:${site.email}">${site.email}</a>.</p>
    </div>`
  );
}

export function supportPage(site: Site): Html {
  return layout(
    "Support",
    html`<div class="legal">
      <h1>Support</h1>
      <p>Email <a href="mailto:${site.email}">${site.email}</a> for help, privacy requests or to report a security issue. We aim to reply within two business days.</p>
      <h2>Common questions</h2>
      <p><strong>My assistant doesn't use Context.</strong> Check that Context is switched on for that chat. Then open the Connect page, pick your app and paste the note into its settings.</p>
      <p><strong>A memory is wrong.</strong> Change it or forget it on the Memories page, or ask your assistant to update it.</p>
      <p><strong>How do I disconnect an assistant?</strong> Remove the Context connector in that assistant's settings. Deleting your account here also revokes every assistant's access.</p>
      ${site.source
        ? html`<p><strong>Can I see how Context works?</strong> Yes, <a href="${site.source}">the code is open source</a>. Bug reports and ideas are welcome as <a href="${site.source}/issues">GitHub issues</a>; please email us instead about anything to do with your account or your data.</p>`
        : ""}
      <p>Setup guides are in the <a href="/docs">help pages</a>.</p>
    </div>`
  );
}

export function privacyPage(site: Site): Html {
  return layout(
    "Privacy Policy",
    html`<div class="legal">
      <h1>Privacy Policy</h1>
      <p class="muted">Last updated 1 January 2027. Context (keepyourcontext.com) is operated by ${site.company} ("we").</p>
      <h2>What we collect</h2>
      <ul>
        <li><strong>Account:</strong> your Google account's email address and its stable account ID, used only to sign you in. We don't receive your Google password, contacts or any other Google data.</li>
        <li><strong>Memories:</strong> the facts you or your connected AI assistants save, with their category, whether you stated them or an assistant inferred them, which assistant saved or edited them, and dates. On Pro, edited, merged and forgotten memories are kept as history in your account; on the free plan they're deleted when they change.</li>
        <li><strong>Work threads:</strong> summaries of ongoing work that your connected AI assistants save so another assistant can continue it (where the work stands, decisions, next steps and short passages of exact text such as error messages), with which assistant saved each one and when. Common password and key formats are removed before saving. The free plan keeps the newest ${FREE_CHECKPOINTS_PER_THREAD} checkpoints of each thread and folds older ones into the thread's summary; Pro keeps them all.</li>
        <li><strong>Invites:</strong> if you join through someone's invite link, we record which account invited you, so we can give you both free Pro. The link leaves a cookie with the invite code for up to 30 days. People who invite you see only how many friends joined, not who.</li>
        <li><strong>Billing (Pro only):</strong> payments are handled by Stripe, through its Link service, which is the seller of record. We never see your card details; we keep only the Stripe customer and subscription IDs needed to know your plan.</li>
        <li><strong>API keys (Pro):</strong> a name and a scrambled form (hash) of each key you create, and when it was last used. We can't read the keys themselves.</li>
        <li><strong>Google Drive backups (Pro):</strong> if you connect Google Drive, the email address of that Google account and an encrypted token that lets us add files to a folder we create. We can only see the files Context makes, never the rest of your Drive.</li>
        <li><strong>Project handoffs:</strong> pins and proposed changes belong to their work thread. We count the days you save and resume, whether the saving and resuming apps match, and optional multiple-choice feedback. These counts contain no project or conversation text.</li>
        <li><strong>Connected assistants:</strong> which AI apps you've approved, when each last used your Context, and the access tokens they use.</li>
        <li><strong>How you found us:</strong> a short label such as "reddit.com", "invite" or "direct", taken from the link or site that brought you here. A cookie holds it for up to 30 days until you sign up. We keep only the label, never the full address.</li>
        <li><strong>Which page you signed up from:</strong> the first page of this site you opened and the page where you clicked sign-in (for example "/guides" or "/tools/context-window"), or a note that you came from an AI app. A cookie holds the first page for up to 30 days until you sign up. Separately, we count how many times each public page is opened by visitors who aren't signed in: a number per page per day, with nothing about who opened it.</li>
        <li><strong>Interest in Pro:</strong> whether we've shown you the plans, which links to Pro you clicked, and whether you opened the upgrade options or the checkout, with dates and counts. We use this to decide what Pro should offer. Clicks by visitors who aren't signed in are only counted, with nothing about who clicked.</li>
        <li><strong>Technical logs:</strong> our hosting provider keeps short-lived request logs (such as time, address and errors) to run and secure the service.</li>
      </ul>
      <h2>How we use it</h2>
      <p>Only to provide Context: to show you your memories and to give them to the AI assistants you've connected, when they ask. We don't sell your data, use it for advertising, or use it to train AI models.</p>
      <p>On Pro, four features process your data with AI models run by Cloudflare (Workers AI) on our behalf. Search by meaning turns each memory and each work checkpoint into a list of numbers (an embedding) that we store so searches can match meaning. Weekly cleanup sends your memories to a model that suggests repeats and outdated facts. Work summaries send the checkpoints of a work thread to a model that writes a short summary of it, which we store with the thread. The weekly digest sends the checkpoints you saved that week to a model that writes a short account of your week, which we store with your account. None of these is used to train models, embeddings are deleted along with their memories and checkpoints, summaries along with their threads, and digests along with your account.</p>
      <p>On every plan, when you import memories into an account that already has some, we send the imported memories and the ones you already had to the same kind of model, which looks for facts that disagree. We store only which memories disagree and a one-sentence reason, so you can choose which to keep. This isn't used to train models either, and it's deleted along with your account.</p>
      <h2>Who it’s shared with</h2>
      <ul>
        <li><strong>AI assistants you connect</strong> (for example Claude, ChatGPT, Gemini or Grok) receive memories when they read your Context. What they do with it is governed by their own privacy policies.</li>
        <li><strong>Service providers:</strong> Cloudflare hosts the service, stores the data and runs the AI models behind the import conflict check and Pro search, cleanup, work summaries and weekly digests; Google provides sign-in, and stores your backups in your own Drive if you connect it; Stripe processes Pro payments and receives your email address when you subscribe.</li>
        <li>Authorities, only where the law requires it.</li>
      </ul>
      <h2>How long we keep it</h2>
      <p>Until you delete it. If Pro ends (paid or free from invites), your history is kept for 30 days, then deleted (your current memories stay). Deleting your account (Account page) permanently removes your account, every memory and its history, your work threads and weekly digests, your API keys and Drive connection, and revokes every connected assistant at once. Backups already in your Google Drive are yours, and stay there until you delete them. Copies in our provider's backups expire within 30 days.</p>
      <h2>Your rights</h2>
      <p>You can view, correct, export (JSON or Markdown) and delete your data yourself at any time. For any other request, including access, objection or questions, email <a href="mailto:${site.email}">${site.email}</a>.</p>
      <h2 id="google">Google user data</h2>
      <p>Context uses Google in two ways, and only with your permission:</p>
      <ul>
        <li><strong>Sign-in</strong> (scopes <code>openid</code> and <code>email</code>): we receive your Google account's email address and its account ID, and use them only to sign you in and to contact you about your account.</li>
        <li><strong>Google Drive backups</strong> (Pro, optional; scope <code>drive.file</code>): if you connect Google Drive, Context creates a "Context Backups" folder and writes copies of your memories there on the schedule you choose, deleting its own older backups beyond the newest 30. It can only see and change the files it creates, never anything else in your Drive. We store an encrypted token for this, and nothing from your Drive.</li>
      </ul>
      <p>We don't share Google user data with anyone, don't use it for advertising, and don't use it to train AI models. Disconnect Drive from the Account page or at <a href="https://myaccount.google.com/connections">myaccount.google.com/connections</a>; deleting your account removes everything we hold. Context's use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
      <h2>Security</h2>
      <p>Data is encrypted in transit, each account can only reach its own memories, and assistants need your explicit approval before they can connect.</p>
      ${site.source
        ? html`<p>You don't have to take this policy on trust: the code that runs Context is public at <a href="${site.source}">${site.source.replace(/^https:\/\//, "")}</a>, and <a href="/version">/version</a> shows the exact version running now. Its README explains, file by file, <a href="${site.source}#what-this-code-does-with-your-data">what the code does with your data</a>. To report a security problem, see <a href="${site.source}/blob/main/SECURITY.md">SECURITY.md</a>.</p>`
        : ""}
      <h2>Children</h2>
      <p>Context is not intended for anyone under 16.</p>
      <h2>Changes</h2>
      <p>We'll update the date above and, for significant changes, tell you by email.</p>
      <h2>Contact</h2>
      <p>${site.company}, <a href="mailto:${site.email}">${site.email}</a>.</p>
    </div>`
  );
}

export function termsPage(site: Site): Html {
  return layout(
    "Terms of Service",
    html`<div class="legal">
      <h1>Terms of Service</h1>
      <p class="muted">Last updated 19 December 2026. These terms are between you and ${site.company} ("we"), the operator of Context (keepyourcontext.com).</p>
      <h2>The service</h2>
      <p>Context stores facts about you, and checkpoints of work in progress, and makes them available to the AI assistants you connect. It is provided as is, and may change or be discontinued. We'll give reasonable notice before shutting it down so you can export your data, and refund any unused prepaid Pro time.</p>
      ${site.source
        ? html`<p>Context's source code is published at <a href="${site.source}">${site.source.replace(/^https:\/\//, "")}</a> under the <a href="${site.source}/blob/main/LICENSE.md">O'Saasy License</a>, which lets you read, change and run your own copy, but not offer it to others as a competing hosted service. These terms cover the hosted service at keepyourcontext.com.</p>`
        : ""}
      <h2>Plans and payment</h2>
      <p>Both plans are for personal use. The free plan keeps your current memories without history, and the newest ${FREE_CHECKPOINTS_PER_THREAD} checkpoints of each work thread, with older ones folded into the thread's summary. Pro (${PRO_PRICE_LABEL.month} or ${PRO_PRICE_LABEL.year}, including any VAT or sales tax; prices may be shown in your local currency) also keeps your full history and every checkpoint, and adds search by meaning, AI summaries and a weekly digest of your work, weekly cleanup suggestions, Google Drive backups and personal API keys. Cleanup suggestions, import conflict checks, work summaries and digests are written by an AI model and can be wrong, so check them before relying on them; applied cleanup changes can be undone from History. API keys are for your own use; keep them secret, as anyone with a key can read and change your memories. Pro is sold through Stripe's Link service, which is the seller of record and handles payment, receipts, taxes and payment support under its own terms.</p>
      <p>Pro renews automatically until you cancel. You can cancel at any time from the Account page or Link; Pro continues until the end of the period you've paid for. Afterwards your account moves to the free plan: your memories and work threads stay, your history is deleted after 30 days, each work thread keeps its newest ${FREE_CHECKPOINTS_PER_THREAD} checkpoints from its next checkpoint on, and backups, cleanup, work summaries, digests and API keys stop working. Refunds follow Link's refund policy and your statutory rights.</p>
      <h2>Invites</h2>
      <p>When someone who is new to Context signs up with your invite link and approves their first AI assistant, you each get 30 days of Pro free. You can earn up to ${MAX_REFERRAL_REWARDS} periods of 30 days this way. If you already pay for Pro, your free days are saved and start when your paid subscription ends. Free Pro has no cash value and can't be exchanged or transferred. We may withhold or remove free Pro gained through fake, duplicate or automated accounts, and may change or end the invite programme, without affecting free Pro already earned honestly.</p>
      <h2>Your account</h2>
      <p>You need a Google account and must be at least 16. You're responsible for what you and your connected assistants save, and for approving only assistants you trust.</p>
      <h2>Your content</h2>
      <p>Your memories and work threads are yours. You give us permission to store them and send them to the assistants you connect, only to provide the service. Don't save other people's sensitive data without their consent, or anything illegal.</p>
      <h2>Fair use</h2>
      <p>There's no set limit on memories for normal personal use. To protect the service, an account can hold up to ${MAX} memories, and ${MAX_TOTAL_ROWS.toLocaleString("en")} including Pro history, and up to ${MAX_CHECKPOINTS.toLocaleString("en")} work checkpoints. Don't attempt to access other accounts, disrupt the service, fill it automatically with bulk data, or use it to store secrets such as passwords. We may suspend accounts that break these terms.</p>
      <h2>AI assistants</h2>
      <p>Connected assistants are third-party services with their own terms. Assistants decide what to save and can make mistakes; review your memories from time to time.</p>
      <h2>Liability</h2>
      <p>To the extent the law allows, we aren't liable for indirect or consequential losses, or for loss of data. Nothing in these terms limits liability that can't be limited by law.</p>
      <h2>Ending</h2>
      <p>You can delete your account at any time from the Account page. This also cancels any Pro subscription.</p>
      <h2>Contact</h2>
      <p><a href="mailto:${site.email}">${site.email}</a></p>
    </div>`
  );
}

// --- Account --------------------------------------------------------------------

export interface AccountInfo {
  email: string;
  /** The plan they get, counting free Pro from invites. */
  plan: Plan;
  /** Paying for Pro. */
  paid: boolean;
  /** Free Pro from invites runs until then (if in the future). */
  proUntil: string | null;
  /** Free Pro days saved while paying; they start when the paid plan ends. */
  bonusDays: number;
  active: number;
  history: number;
  historyUntil: string | null;
  /** Billing is configured (Stripe keys and prices set). */
  billing: boolean;
  /** Has a Stripe customer, so the portal can show invoices and manage the subscription. */
  canManage: boolean;
  /** Just back from a completed checkout. */
  upgraded: boolean;
  /** Pro tools (shown on Pro only). */
  keys: ApiKey[];
  /** A key that was just created, shown once. */
  newKey?: string;
  mcpUrl: string;
  backup: BackupInfo | null;
  backupsAvailable: boolean;
  cleanup: { available: boolean; auto: boolean; lastRun: string | null; pending: number };
  /** One-line result of the last action, e.g. "Backup saved to Google Drive." */
  notice?: string;
}

function upgradeButtons(a: AccountInfo, lead: string): Html {
  if (!a.billing) return html`<p class="muted">Paid Pro is coming soon.</p>`;
  return html`<p>${lead}</p>
    <div class="row" style="margin-top:14px">
      <form method="post" action="/billing/checkout"><input type="hidden" name="interval" value="month"><button class="btn btn-primary">Get Pro for ${PRO_PRICE_LABEL.month}</button></form>
      <form method="post" action="/billing/checkout"><input type="hidden" name="interval" value="year"><button class="btn btn-ghost">Or ${PRO_PRICE_LABEL.year} (save 20%)</button></form>
    </div>
    <p class="muted" style="font-size:.85rem;margin-top:10px">Prices include tax. Cancel any time.</p>`;
}

function planSection(a: AccountInfo): Html {
  const manage = a.canManage
    ? html`<form method="post" action="/billing/portal" style="margin-top:12px"><button>Manage subscription and invoices</button></form>`
    : "";
  if (a.paid) {
    return html`${a.upgraded ? html`<p class="warn">Welcome to Pro, and thank you.</p>` : ""}
      <p>You're on <strong>Pro</strong>. You can undo any change on the <a href="/history">History</a> page, and your AI apps find memories by meaning, not only by words.</p>
      ${a.bonusDays > 0
        ? html`<p class="muted">You’ve also earned ${a.bonusDays} free days from invites. We’ll use them if your paid plan ends.</p>`
        : ""}
      ${manage}`;
  }
  if (a.plan === "pro" && a.proUntil) {
    return html`<p>You have <strong>free Pro until ${formatDate(a.proUntil)}</strong>, thanks to invites.</p>
      ${upgradeButtons(a, "Want to keep Pro after that?")}
      ${manage}`;
  }
  const leftover =
    a.history > 0 && a.historyUntil
      ? html`<p class="warn">${a.history} old version${a.history === 1 ? " is" : "s are"} still kept from before. ${a.history === 1 ? "It" : "They"} will be deleted on ${formatDate(a.historyUntil)} unless you get Pro.</p>`
      : "";
  return html`${a.upgraded ? html`<p class="warn">Thanks! We’re confirming your payment. Refresh this page in a few seconds.</p>` : ""}
    <p>You're on the <strong>free plan</strong>.</p>
    ${leftover}
    ${upgradeButtons(a, "Pro adds undo, search by meaning, summaries of your work, a weekly tidy-up, Google Drive backups and API keys.")}
    <p class="muted" style="margin-top:12px">Or get Pro free: <a href="/invite">invite a friend</a>.</p>
    ${manage}`;
}

function proTools(a: AccountInfo): Html {
  return html`${a.cleanup.available ? cleanupSettings(a) : ""} ${a.backupsAvailable ? backupSection(a) : ""} ${apiKeySection(a)}`;
}

function cleanupSettings(a: AccountInfo): Html {
  const c = a.cleanup;
  return html`<h2>Automatic cleanup</h2>
    <p>Once a week, Context looks for memories that repeat each other or are out of date, and asks if you want to fix them.
      ${c.lastRun ? html`Last checked ${formatDate(c.lastRun)}.` : "The first check runs within a day."}
      ${c.pending ? html`<a href="/cleanup">Review ${c.pending} suggestion${c.pending === 1 ? "" : "s"}</a>.` : html`<a href="/cleanup">See cleanup</a>.`}</p>
    <form method="post" action="/cleanup/auto" class="row" style="margin-top:10px">
      <label style="display:flex;gap:8px;align-items:center;font-weight:400">
        <input type="checkbox" name="auto" value="1" ${c.auto ? "checked" : ""} style="width:auto">
        Combine repeats without asking me (you can undo it in History)
      </label>
      <button class="btn btn-ghost btn-small">Save</button>
    </form>`;
}

function backupSection(a: AccountInfo): Html {
  const b = a.backup;
  if (!b) {
    return html`<h2>Back up to Google Drive</h2>
      <p>Every day, a copy of your memories goes into a “Context Backups” folder in your Google Drive. Context can only see the files it makes there. The newest 30 backups are kept.</p>
      <p style="margin-top:12px"><a class="btn btn-ghost" href="/backup/google/connect">Connect Google Drive</a></p>`;
  }
  return html`<h2>Back up to Google Drive</h2>
    <p>Backing up to the “Context Backups” folder${b.account_email ? html` in <strong>${b.account_email}</strong>` : ""}.
      ${b.last_backup_at ? html`Last backup ${formatDateTime(b.last_backup_at)}.` : "The first backup hasn't run yet."}</p>
    ${b.last_error ? html`<p class="warn">${b.last_error}${b.needs_reconnect ? html` <a href="/backup/google/connect">Connect again</a>` : ""}</p>` : ""}
    <div class="row" style="margin-top:12px;align-items:center">
      <form method="post" action="/backup/frequency" class="row" style="align-items:center">
        <select name="frequency" aria-label="How often" style="width:auto">
          <option value="daily" ${b.frequency === "daily" ? "selected" : ""}>Every day</option>
          <option value="weekly" ${b.frequency === "weekly" ? "selected" : ""}>Every week</option>
        </select>
        <button class="btn btn-ghost btn-small">Save</button>
      </form>
      <form method="post" action="/backup/now"><button class="btn btn-ghost btn-small">Back up now</button></form>
      <form method="post" action="/backup/disconnect"><button class="btn-small">Disconnect</button></form>
    </div>
    <p class="muted" style="font-size:.85rem;margin-top:8px">Disconnecting stops backups. Files already in your Drive stay there.</p>`;
}

function apiKeySection(a: AccountInfo): Html {
  const created = a.newKey
    ? html`<div class="note stack" style="margin:12px 0">
        <p><strong>Copy your new key now.</strong> For your security, it won't be shown again.</p>
        <div class="copy-row"><code id="new-key">${a.newKey}</code><button class="btn btn-ghost btn-small" type="button" data-copy="new-key">Copy</button></div>
      </div>`
    : "";
  return html`<h2 id="api-keys">API keys</h2>
    <p>Use Context from scripts, or from AI tools that can't sign in themselves. Claude Code, Cursor and Codex don't need one: they sign in like the chat apps (see <a href="/connect">Connect</a>). A key can read and change all your memories, so keep it secret. <a href="/docs#api">How to use a key</a></p>
    ${created}
    ${a.keys.length
      ? html`<div class="stack" style="margin-top:12px">${a.keys.map(
          (k) => html`<div class="card" style="margin:0">
            <div><strong>${k.name}</strong> <code>${k.prefix}…</code></div>
            <div class="meta">
              <span>Created ${formatDate(k.created_at)}</span>
              <span>${k.last_used_at ? `Last used ${formatDate(k.last_used_at)}` : "Not used yet"}</span>
              <form class="inline" method="post" action="/account/keys/${k.id}/revoke"><button>Delete</button></form>
            </div>
          </div>`
        )}</div>`
      : ""}
    <form method="post" action="/account/keys" class="row" style="margin-top:12px;max-width:520px">
      <input name="name" placeholder="Name, e.g. Claude Code" maxlength="40" required aria-label="Key name" style="flex:1">
      <button class="btn btn-ghost">Create key</button>
    </form>
    <p class="muted" style="font-size:.85rem;margin-top:8px">Memories saved with a key carry that key’s name.</p>`;
}

const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";

// --- Cleanup (Pro) ----------------------------------------------------------------

export function cleanupPage(
  items: SuggestionView[],
  opts: { pro: boolean; available: boolean; billing: boolean; lastRun: string | null; canRunNow: boolean; notice?: string }
): Html {
  if (!opts.pro || !opts.available) {
    return layout(
      "Cleanup",
      html`<div class="empty">
          ${Crab("sleeping")}
          <h1>${opts.available ? "Cleanup is part of Pro" : "Cleanup isn't set up here"}</h1>
          <p class="lead">${opts.available ? "Once a week, Context finds memories that repeat each other or are out of date, and asks if you want to fix them." : "This server has no Workers AI binding."}</p>
          ${opts.available
            ? html`<div class="row">
                ${opts.billing ? html`<a class="btn btn-primary" href="${proLink("cleanup")}">See Pro</a>` : ""}
                <a class="btn btn-ghost" href="/invite">Get it free with invites</a>
              </div>`
            : ""}
        </div>`,
      { signedIn: true }
    );
  }
  const memoryLine = (m: Memory) =>
    html`<li>${m.content} <span class="muted" style="font-size:.85rem">(${CATEGORY_LABELS[m.category]}, ${m.source})</span></li>`;
  const card = (s: SuggestionView) => html`<div class="card">
      <div class="meta" style="margin-top:0"><strong>${s.kind === "merge" ? "Combine" : "Forget"}</strong> <span>${s.reason}</span></div>
      <ul style="margin:8px 0">${s.memories.map(memoryLine)}</ul>
      ${s.kind === "merge" ? html`<div><span class="muted">Into:</span> ${s.content}</div>` : ""}
      <div class="meta">
        <form class="inline" method="post" action="/cleanup/${s.id}/apply"><button class="btn btn-primary btn-small">${s.kind === "merge" ? "Combine" : "Forget"}</button></form>
        <form class="inline" method="post" action="/cleanup/${s.id}/dismiss"><button>Keep as is</button></form>
      </div>
    </div>`;
  return layout(
    "Cleanup",
    html`<h1>Cleanup</h1>
      ${opts.notice ? html`<p class="note">${opts.notice}</p>` : ""}
      <p class="lead">These memories repeat each other or look out of date. You can undo anything you change here from <a href="/history">History</a>.</p>
      <p class="muted">${opts.lastRun ? html`Last checked ${formatDateTime(opts.lastRun)}.` : "Not checked yet."} Context checks once a week.</p>
      <div class="row" style="margin:14px 0">
        ${opts.canRunNow
          ? html`<form method="post" action="/cleanup/run"><button class="btn btn-ghost btn-small">Check now</button></form>`
          : html`<span class="muted" style="font-size:.9rem">You can check again in an hour.</span>`}
        ${items.some((s) => s.kind === "merge")
          ? html`<form method="post" action="/cleanup/apply-all"><button class="btn btn-ghost btn-small">Combine all repeats</button></form>`
          : ""}
      </div>
      ${items.length === 0
        ? html`<div class="empty">${Crab("curious")}<p class="lead">Nothing to tidy up right now.</p></div>`
        : items.map(card)}`,
    { signedIn: true }
  );
}

export function accountPage(a: AccountInfo, error?: string): Html {
  return layout(
    "Account",
    html`<h1>Account</h1>
      <p class="lead">Signed in as <strong>${a.email}</strong>, with ${a.active.toLocaleString("en")} memor${a.active === 1 ? "y" : "ies"}.</p>
      ${a.notice ? html`<p class="note">${a.notice}</p>` : ""}
      <h2>Plan</h2>
      ${planSection(a)}
      ${a.plan === "pro" ? proTools(a) : ""}
      <h2>Download</h2>
      <p class="muted"><a href="/export/memories.md" download>Download a copy</a> of every memory. (For other apps: <a href="/export/memories.json" download>data file</a>.)</p>
      <h2>Delete account</h2>
      <div class="danger-zone stack">
        <p class="muted">This deletes everything, stops any payments and disconnects your AI apps. You can’t undo it.</p>
        ${error ? html`<p class="warn">${error}</p>` : ""}
        <form method="post" action="/account/delete" class="stack" style="max-width:420px">
          <label for="confirm">Type <strong>delete</strong> to confirm</label>
          <input id="confirm" name="confirm" autocomplete="off" required>
          <div><button class="btn btn-danger">Delete my account</button></div>
        </form>
      </div>`,
    { signedIn: true, current: "/account" }
  );
}

// --- History --------------------------------------------------------------------

export function historyPage(entries: HistoryEntry[], opts: { plan: Plan; billing: boolean; historyUntil: string | null }): Html {
  const pro = opts.plan === "pro";
  if (!pro && entries.length === 0) {
    return layout(
      "History",
      html`<div class="empty">
          ${Crab("sleeping")}
          <h1>History is part of Pro</h1>
          <p class="lead">Pro keeps every old version, so you can undo any change.</p>
          <div class="row">
            ${opts.billing ? html`<a class="btn btn-primary" href="${proLink("history")}">See Pro</a>` : ""}
            <a class="btn btn-ghost" href="/invite">Get it free with invites</a>
          </div>
        </div>`,
      { signedIn: true, current: "/history" }
    );
  }
  return layout(
    "History",
    html`<h1>History</h1>
      ${pro
        ? html`<p class="lead">Old versions and forgotten memories, newest first.</p>`
        : html`<p class="warn">These were kept from before${opts.historyUntil ? html` and will be deleted on ${formatDate(opts.historyUntil)}` : ""}. <a href="${proLink("history")}">Get Pro</a> to keep and restore them.</p>`}
      ${entries.length === 0
        ? html`<div class="empty">${Crab("curious")}<p class="lead">Nothing here yet. When a memory changes, the old version is kept here.</p></div>`
        : ""}
      ${entries.map(historyCard(pro))}`,
    { signedIn: true, current: "/history" }
  );
}

const who = (editor: string | null) => (!editor ? "" : editor === "You" ? " by you" : ` by ${editor}`);

// The old version is labelled "Before" and what it became "After". When an edit kept the
// same text, say what did change, so the two don't look identical.
function historyCard(pro: boolean) {
  return (e: HistoryEntry): Html => {
    let heading: string;
    let after: Html | string = "";
    if (e.status === "forgotten") {
      heading = `Forgotten ${formatDate(e.updated_at)}`;
    } else {
      const merged = e.next_sources > 1;
      heading = `${merged ? "Joined" : "Changed"} ${formatDate(e.updated_at)}${who(e.next_edited_by)}`;
      if (e.next_content !== null) {
        const notes = [
          e.next_category && e.next_category !== e.category
            ? `category changed from ${CATEGORY_LABELS[e.category]} to ${CATEGORY_LABELS[e.next_category]}`
            : "",
          e.next_explicit !== null && e.next_explicit !== e.explicit
            ? e.next_explicit ? "marked as something you said" : "marked as an AI guess"
            : ""
        ].filter(Boolean);
        const sameText = e.next_content === e.content;
        after = html`<div class="meta"><strong>${merged ? "Joined into" : "After"}:</strong>&nbsp;${sameText
          ? html`<span>same text${notes.length ? `; ${notes.join("; ")}` : ""}</span>`
          : html`<span style="color:var(--ink)">${e.next_content}</span>${notes.length ? html`<span>(${notes.join("; ")})</span>` : ""}`}</div>`;
      }
    }
    return html`<div class="card">
      <div class="meta" style="margin-top:0">${heading}</div>
      <div><span class="muted">${e.status === "forgotten" ? "Memory" : "Before"}:</span> ${e.content}</div>
      ${after}
      <div class="meta">
        <span>${CATEGORY_LABELS[e.category]}</span>
        <span>Saved by ${e.source}</span>
        ${pro ? html`<form class="inline" method="post" action="/history/${e.id}/restore"><button>Restore${e.status === "forgotten" ? "" : " this version"}</button></form>` : ""}
      </div>
    </div>`;
  };
}

export function accountDeletedPage(): Html {
  return layout(
    "Account deleted",
    html`<div class="empty">${Crab("waving")}
      <h1>Your account has been deleted</h1>
      <p class="lead">Your memories are gone and your AI apps are disconnected.</p>
      <a class="btn btn-ghost" href="/">Back to Context</a></div>`
  );
}

// --- Stats (ADMIN_EMAILS only) ----------------------------------------------------

export function statsPage(rows: SourceStats[], active: ActiveUsers, pages: { days: number | null; rows: PageStats[] }, handoffs: Awaited<ReturnType<typeof handoffStats>>, pro: ProStats): Html {
  const sum = (k: Exclude<keyof SourceStats, "source">) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
  const t = {
    signups: sum("signups"), last7: sum("last7"), last30: sum("last30"), connected: sum("connected"), saved: sum("saved"),
    twoApps: sum("twoApps"), active: sum("active"), active2: sum("active2"), paid: sum("paid"), invitePro: sum("invitePro"), grantedPro: sum("grantedPro")
  };
  const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");
  const steps: [string, number][] = [
    ["Signed up", t.signups],
    ["Connected an AI app", t.connected],
    ["An AI saved a memory", t.saved],
    ["Connected a second AI app", t.twoApps]
  ];
  return layout(
    "Stats",
    html`<style>
        .stats-table { width: 100%; border-collapse: collapse; margin: 10px 0 28px; font-size: .95rem; }
        .stats-table th, .stats-table td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); }
        .stats-table th { color: var(--faint); font-weight: 600; font-size: .84rem; }
        .stats-table .n { text-align: right; font-variant-numeric: tabular-nums; }
        .table-scroll { overflow-x: auto; }
      </style>
      <h1>Stats</h1>
      <h2>Project handoffs</h2>
      <p>Accounts since handoff tracking began: ${handoffs.saved_users} saved a checkpoint,
        ${handoffs.resumed} resumed, ${handoffs.repeated} resumed on two or more UTC days.</p>
      <p>${handoffs.same} resumed in the saving app · ${handoffs.cross} resumed in another app. Accounts can appear in both.</p>
      ${handoffs.feedback.length ? html`<h3>What people still had to explain</h3><ul>${handoffs.feedback.map(f => html`<li>${f.answer}: ${f.n}</li>`)}</ul>` : ""}
      <div class="stats">
        <div><b>${t.signups}</b><span>signups</span></div>
        <div><b>${t.last7}</b><span>last 7 days</span></div>
        <div><b>${t.last30}</b><span>last 30 days</span></div>
        <div><b>${t.active2}</b><span>active with 2+ apps this week</span></div>
      </div>

      <h2>Funnel</h2>
      <div class="table-scroll"><table class="stats-table">
        <tr><th>Step</th><th class="n">Users</th><th class="n">Of signups</th><th class="n">Of previous step</th></tr>
        ${steps.map(([label, n], i) => html`<tr><td>${label}</td><td class="n">${n}</td><td class="n">${pct(n, t.signups)}</td><td class="n">${i ? pct(n, steps[i - 1][1]) : ""}</td></tr>`)}
      </table></div>

      <h2>Active users</h2>
      <div class="stats">
        <div><b>${active.dau}</b><span>today (DAU)</span></div>
        <div><b>${active.wau}</b><span>last 7 days (WAU)</span></div>
        <div><b>${active.mau}</b><span>last 30 days (MAU)</span></div>
        <div><b>${pct(active.dau, active.mau)}</b><span>DAU / MAU</span></div>
      </div>
      <div class="table-scroll"><table class="stats-table">
        <tr><th>This week</th><th class="n">Users</th><th class="n">Of signups</th></tr>
        <tr><td>Used any AI app</td><td class="n">${t.active}</td><td class="n">${pct(t.active, t.signups)}</td></tr>
        <tr><td>Used 2+ AI apps</td><td class="n">${t.active2}</td><td class="n">${pct(t.active2, t.signups)}</td></tr>
      </table></div>
      <details>
        <summary>Last 30 days</summary>
        <div class="table-scroll"><table class="stats-table">
          <tr><th>Day (UTC)</th><th class="n">DAU</th><th class="n">WAU</th><th class="n">MAU</th></tr>
          ${[...active.days].reverse().map((d) => html`<tr><td>${d.day}</td><td class="n">${d.dau}</td><td class="n">${d.wau}</td><td class="n">${d.mau}</td></tr>`)}
        </table></div>
      </details>

      <h2>Pro</h2>
      <div class="table-scroll"><table class="stats-table">
        <tr><th>Pro now</th><th class="n">Users</th></tr>
        <tr><td>Paying</td><td class="n">${t.paid}</td></tr>
        <tr><td>Free from invites</td><td class="n">${t.invitePro}</td></tr>
        <tr><td>Granted by hand</td><td class="n">${t.grantedPro}</td></tr>
      </table></div>
      <div class="table-scroll"><table class="stats-table">
        <tr><th>Interest in Pro</th><th class="n">Users</th></tr>
        <tr><td>Shown the plans page</td><td class="n">${pro.users.offer}</td></tr>
        <tr><td>Chose Free there</td><td class="n">${pro.users.free}</td></tr>
        <tr><td>Clicked a Pro link</td><td class="n">${pro.users.link}</td></tr>
        <tr><td>Saw the upgrade buttons on Account</td><td class="n">${pro.users.account}</td></tr>
        <tr><td>Went to checkout</td><td class="n">${pro.users.checkout}</td></tr>
        ${pro.checkouts.map((p) => html`<tr><td>&nbsp;&nbsp;from ${p.place}</td><td class="n">${p.users}</td></tr>`)}
      </table></div>
      <div class="table-scroll"><table class="stats-table">
        <tr><th>Pro link</th><th class="n">Users</th><th class="n">Signed-out clicks</th></tr>
        ${pro.links.map((p) => html`<tr><td>${p.place}</td><td class="n">${p.users}</td><td class="n">${p.signedOut}</td></tr>`)}
      </table></div>

      <h2>By source</h2>
      <div class="table-scroll"><table class="stats-table">
        <tr><th>Source</th><th class="n">Signups</th><th class="n">Last 30 days</th><th class="n">Connected</th><th class="n">2+ apps</th><th class="n">2+ apps %</th></tr>
        ${rows.map((r) => html`<tr><td>${r.source}</td><td class="n">${r.signups}</td><td class="n">${r.last30}</td><td class="n">${r.connected}</td><td class="n">${r.twoApps}</td><td class="n">${pct(r.twoApps, r.signups)}</td></tr>`)}
      </table></div>

      <h2 id="pages">Pages</h2>
      <p class="muted" style="font-size:.92rem">${[7, 30, 90, null].map((d, i) => html`${i ? " · " : ""}${d === pages.days ? html`<b>${d ? `${d} days` : "All time"}</b>` : html`<a href="/stats?days=${d ?? "all"}#pages">${d ? `${d} days` : "All time"}</a>`}`)}</p>
      <div class="table-scroll"><table class="stats-table">
        <tr><th>Page</th><th class="n">Views</th><th class="n">Sign-ups (first page)</th><th class="n">Sign-ups (last page)</th><th class="n">First page per 100 views</th></tr>
        ${pages.rows.map(
          (r) => html`<tr><td>${r.path.startsWith("/") ? html`<a href="${r.path}">${r.path}</a>` : r.path}</td><td class="n">${r.views}</td><td class="n">${r.firstPage}</td><td class="n">${r.lastPage}</td><td class="n">${r.views ? (Math.round((r.firstPage / r.views) * 1000) / 10).toString() : "–"}</td></tr>`
        )}
      </table></div>

      <h2>How these are counted</h2>
      <ul class="muted" style="font-size:.9rem">
        <li><b>Pages</b> counts since 16 December 2026, only pages that work without signing in. A view is a signed-out person opening the page; bots, link previews and prefetches aren't counted. <b>First page</b> is the first of these pages someone saw (within 30 days) before signing up; <b>last page</b> is the one they clicked sign-in on. Sign-ups that started from an AI app's connect flow, like ChatGPT's plugin, or went straight to sign-in, are listed under those labels instead.</li>
        <li><b>Source</b> is the first <code>utm_source</code>, <code>ref</code> or <code>via</code> link tag, or else the referring site, seen before sign-up. "invite" means an invite link, "direct" means neither, "unknown" means the account predates tracking.</li>
        <li><b>Connected</b> means approving an AI app on the consent page, or that app using Context. Apps are counted by name (ChatGPT, Claude, Gemini, Grok, ...), so reconnecting the same app doesn't count twice.</li>
        <li><b>An AI saved a memory</b> means an AI app called remember or import_memories. Imports and edits on this site don't count.</li>
        <li><b>Active</b> means an AI app read or wrote this person's memories (any tool call), recorded at most once an hour per app. Visits to this site don't count. DAU, WAU and MAU count UTC days; days before 16 December 2026 are estimated from each app's last use and memories saved or edited by an AI, so they undercount.</li>
        <li><b>Interest in Pro</b> counts since January 2027, each account once per row. The plans page is shown once to each Free account, on its first plain visit to the home page, and never while connecting an AI app.</li>
        <li>For accounts from before tracking, connections and AI saves are estimated from memories saved by an app (leaving out batches too big to be anything but imports), and their activity counts only those saves and edits.</li>
      </ul>`,
    { signedIn: true }
  );
}
