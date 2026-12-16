// Page attribution for the private /stats page: how often each public page is viewed by
// signed-out visitors, and which page led to each sign-up. Only pages that work without signing
// in are tracked, and only as counts per page per day: no visitor ids, no IP addresses.
import { ARTICLES, articlePath } from "./content";

/** Every public page that doesn't need sign-in, apart from guides and blog posts (added below). Also the sitemap. */
export const STATIC_PUBLIC_PAGES = [
  "/",
  "/what-ai-knows",
  "/tools",
  "/tools/context-window",
  "/tools/chatgpt-export-viewer",
  "/tools/continue-in-new-chat",
  "/guides",
  "/blog",
  "/docs",
  "/support",
  "/privacy",
  "/terms"
];

/** All tracked pages, in the order /stats lists them when their numbers tie. */
export const PUBLIC_PAGES = [...STATIC_PUBLIC_PAGES, ...ARTICLES.map(articlePath)];
const TRACKED = new Set(PUBLIC_PAGES);

/** Sign-ups that didn't come from a public page get one of these labels instead. */
export const FROM_APP = "(sign-in from an AI app)";
export const NO_PAGE = "(no page: straight to sign-in)";
const LABELS = new Set([FROM_APP, NO_PAGE]);

/** The first public page a visitor saw, kept until they sign up (first touch, like SOURCE_COOKIE). */
export const LANDING_COOKIE = "__Host-context-land";

export const isTrackedPage = (path: string) => TRACKED.has(path);

/** A page path or label read back from a cookie, or null if it isn't one we'd have written. */
export const validPage = (value: string | undefined | null): string | null => {
  if (!value) return null;
  let v: string;
  try {
    v = decodeURIComponent(value);
  } catch {
    return null;
  }
  return isTrackedPage(v) || LABELS.has(v) ? v : null;
};

// Crawlers, link previews and scripts. Real browsers all send "Mozilla/".
const NOT_A_PERSON = /bot|crawl|spider|slurp|preview|fetch|curl|wget|python|http-?client|headless|lighthouse|monitor|facebookexternalhit|embedly|scan/i;

/** Whether a request looks like a person opening the page: a browser, not a bot or a prefetch. */
export function isPersonViewing(userAgent: string | undefined, purpose: string | undefined): boolean {
  if (!userAgent || !/mozilla\//i.test(userAgent) || NOT_A_PERSON.test(userAgent)) return false;
  return !/prefetch|prerender/i.test(purpose ?? "");
}

/** Adds one view of a page today (UTC). One row per page per day. */
export async function recordView(db: D1Database, path: string): Promise<void> {
  await db
    .prepare(`INSERT INTO page_views (day, path, views) VALUES (date('now'), ?, 1) ON CONFLICT (day, path) DO UPDATE SET views = views + 1`)
    .bind(path)
    .run();
}

/** The page the visitor signed up from: /login's Referer if it's one of our public pages, or a label. */
export function signupPage(next: string, referer: string | undefined, publicUrl: string): string {
  if (next.startsWith("/authorize")) return FROM_APP;
  if (!referer) return NO_PAGE;
  try {
    const url = new URL(referer);
    if (url.origin === new URL(publicUrl).origin && isTrackedPage(url.pathname)) return url.pathname;
  } catch {
    // A malformed Referer counts as none.
  }
  return NO_PAGE;
}

export interface PageStats {
  path: string;
  views: number;
  /** Sign-ups whose first public page was this one. */
  firstPage: number;
  /** Sign-ups who clicked sign-in on this page. */
  lastPage: number;
}

/** Views and sign-ups per page over the last `days` days (all time when null), most sign-ups first. */
export async function pageStats(db: D1Database, days: number | null): Promise<PageStats[]> {
  const since = days === null ? "0000" : new Date(Date.now() - days * 86400_000).toISOString();
  const [views, first, last] = await db.batch<{ path: string; n: number }>([
    db.prepare(`SELECT path, SUM(views) AS n FROM page_views WHERE day >= substr(?, 1, 10) GROUP BY path`).bind(since),
    db.prepare(`SELECT landing_page AS path, COUNT(*) AS n FROM users WHERE landing_page IS NOT NULL AND created_at >= ? GROUP BY landing_page`).bind(since),
    db.prepare(`SELECT signup_page AS path, COUNT(*) AS n FROM users WHERE signup_page IS NOT NULL AND created_at >= ? GROUP BY signup_page`).bind(since)
  ]);
  const rows = new Map<string, PageStats>();
  const row = (path: string) => {
    let r = rows.get(path);
    if (!r) rows.set(path, (r = { path, views: 0, firstPage: 0, lastPage: 0 }));
    return r;
  };
  for (const path of PUBLIC_PAGES) row(path);
  for (const v of views.results) row(v.path).views = v.n;
  for (const f of first.results) row(f.path).firstPage = f.n;
  for (const l of last.results) row(l.path).lastPage = l.n;
  const order = (p: string) => (LABELS.has(p) ? -1 : PUBLIC_PAGES.indexOf(p));
  return [...rows.values()].sort(
    (a, b) => b.firstPage + b.lastPage - (a.firstPage + a.lastPage) || b.views - a.views || order(a.path) - order(b.path)
  );
}
