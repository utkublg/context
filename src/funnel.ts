// Funnel tracking for the private /stats page: where new users come from, and whether they go on
// to connect an AI app, have it save a memory, and connect a second one. Only short labels are
// kept ("reddit.com", "producthunt", "invite"), never full URLs or other query parameters.
import { NOW_SQL } from "./memories";

/** First touch wins: set on a public page visit, read when the account is created. */
export const SOURCE_COOKIE = "__Host-context-src";

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, "")
    .slice(0, 40) || null;

// Referrers that are really the same site, so the source table doesn't split one channel in two.
const SITE_ALIASES: Record<string, string> = {
  "t.co": "x.com",
  "twitter.com": "x.com",
  "lnkd.in": "linkedin.com",
  "producthunt.com": "producthunt",
  "youtu.be": "youtube.com"
};

/** Where a visit came from: ?utm_source= (or ?ref= / ?via=), else the referring site. Null when neither. */
export function visitSource(url: string, referer: string | undefined, publicUrl: string): string | null {
  const params = new URL(url).searchParams;
  const tag = params.get("utm_source") ?? params.get("ref") ?? params.get("via");
  if (tag) return clean(tag);
  if (!referer) return null;
  let host: string;
  try {
    host = new URL(referer).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!host || host === new URL(publicUrl).hostname) return null;
  host = host.replace(/^(www|m|mobile|old|new|out|l|lm)\./, "");
  if (host.endsWith(".reddit.com")) host = "reddit.com";
  return SITE_ALIASES[host] ?? clean(host);
}

/** Called when the user approves an AI app (or it reconnects). The first time is the "connected" step. */
export async function recordConnect(db: D1Database, userId: string, app: string): Promise<void> {
  await db
    .prepare(`INSERT INTO user_apps (user_id, app, connected_at) VALUES (?, ?, ${NOW_SQL}) ON CONFLICT DO NOTHING`)
    .bind(userId, app)
    .run();
}

/** Called on every MCP tool call. Writes at most once an hour per app, to stay well inside D1's free
 *  writes. Marks the day as active in user_days when it does, so that costs nothing extra per call. */
export async function recordUse(db: D1Database, userId: string, app: string): Promise<void> {
  const { meta } = await db
    .prepare(
      `INSERT INTO user_apps (user_id, app, connected_at, used_at) VALUES (?, ?, ${NOW_SQL}, ${NOW_SQL})
       ON CONFLICT (user_id, app) DO UPDATE SET used_at = excluded.used_at
       WHERE used_at IS NULL OR used_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour') OR used_at < date('now')`
    )
    .bind(userId, app)
    .run();
  if (meta.changes > 0) {
    await db.prepare(`INSERT OR IGNORE INTO user_days (day, user_id) VALUES (date('now'), ?)`).bind(userId).run();
  }
}

export interface ActiveUsers {
  dau: number;
  wau: number;
  mau: number;
  /** Last 30 UTC days, oldest first: users active that day, and in the 7 and 30 days ending on it. */
  days: { day: string; dau: number; wau: number; mau: number }[];
}

/** Daily, weekly and monthly active users from user_days. Reads each of the last 59 days once (the
 *  30 shown, and the 29 before them that the first 30-day window needs) and counts here, because
 *  counting every window in SQL read the same rows again for each of them. */
export async function activeUsers(db: D1Database): Promise<ActiveUsers> {
  const now = Date.now();
  const dayAgo = (n: number) => new Date(now - n * 86400_000).toISOString().slice(0, 10);
  // One row per day, its users joined with commas (ids are UUIDs): about half the size of a row per user.
  // D1 allows 2 MB per value, so this holds up to about 54,000 active users in a day.
  const { results } = await db
    .prepare(`SELECT day, group_concat(user_id) AS users FROM user_days WHERE day >= ? GROUP BY day`)
    .bind(dayAgo(58))
    .all<{ day: string; users: string }>();
  const usersOn = new Map(results.map((r) => [r.day, r.users.split(",")]));

  const days: ActiveUsers["days"] = [];
  // Going forward a day at a time: how many days ago each user was last active, as of that day.
  const lastSeen = new Map<string, number>();
  for (let ago = 58; ago >= 0; ago--) {
    const users = usersOn.get(dayAgo(ago)) ?? [];
    for (const u of users) lastSeen.set(u, ago);
    if (ago > 29) continue;
    let wau = 0;
    let mau = 0;
    for (const seen of lastSeen.values()) {
      if (seen < ago + 7) wau++;
      if (seen < ago + 30) mau++;
    }
    days.push({ day: dayAgo(ago), dau: users.length, wau, mau });
  }
  const today = days[days.length - 1];
  return { dau: today.dau, wau: today.wau, mau: today.mau, days };
}

/** Called after an AI app saves memories with remember. Only the first time is kept. */
export async function recordAiSave(db: D1Database, userId: string): Promise<void> {
  await db.prepare(`UPDATE users SET first_ai_save_at = ${NOW_SQL} WHERE id = ? AND first_ai_save_at IS NULL`).bind(userId).run();
}

export interface SetupProgress {
  /** Connected AI apps, oldest first: whether each has made a tool call, and whether the user added Context's note to its settings. */
  apps: { app: string; used: boolean; instructed: boolean }[];
  /** An AI app has saved a memory with remember (imports don't count). */
  aiSaved: boolean;
}

/** What the setup checklist needs from user_apps and users. */
export async function setupProgress(db: D1Database, userId: string): Promise<SetupProgress> {
  const [apps, user] = await db.batch([
    db
      .prepare(
        `SELECT app, used_at IS NOT NULL AS used, instructions_at IS NOT NULL AS instructed
         FROM user_apps WHERE user_id = ? ORDER BY connected_at`
      )
      .bind(userId),
    db.prepare(`SELECT first_ai_save_at IS NOT NULL AS saved FROM users WHERE id = ?`).bind(userId)
  ]);
  return {
    apps: (apps.results as { app: string; used: number; instructed: number }[]).map((r) => ({
      app: r.app,
      used: !!r.used,
      instructed: !!r.instructed
    })),
    aiSaved: !!(user.results[0] as { saved: number } | undefined)?.saved
  };
}

/** The user says they pasted Context's note into this app's custom instructions. */
export async function recordInstructions(db: D1Database, userId: string, app: string): Promise<void> {
  await db
    .prepare(`UPDATE user_apps SET instructions_at = ${NOW_SQL} WHERE user_id = ? AND app = ? AND instructions_at IS NULL`)
    .bind(userId, app)
    .run();
}

/** When the user connected their first AI app, or null if they haven't. */
export async function firstConnectedAt(db: D1Database, userId: string): Promise<string | null> {
  const row = await db.prepare(`SELECT MIN(connected_at) AS at FROM user_apps WHERE user_id = ?`).bind(userId).first<{ at: string | null }>();
  return row?.at ?? null;
}

export interface SourceStats {
  source: string;
  signups: number;
  last7: number;
  last30: number;
  /** Connected at least one AI app. */
  connected: number;
  /** An AI saved at least one memory. */
  saved: number;
  /** Connected two or more different AI apps. */
  twoApps: number;
  /** Used any AI app in the last 7 days. */
  active: number;
  /** Used two or more AI apps in the last 7 days. */
  active2: number;
  paid: number;
  invitePro: number;
  grantedPro: number;
}

/** One row per signup source. Two full scans (users, user_apps): cheap, as both are one row per user or per app. */
export async function funnelStats(db: D1Database): Promise<SourceStats[]> {
  const { results } = await db
    .prepare(
      `WITH a AS (
         SELECT user_id, COUNT(*) AS apps,
                SUM(used_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')) AS active_apps
         FROM user_apps GROUP BY user_id
       ),
       u AS (
         SELECT COALESCE(u.source, 'unknown') AS source, u.created_at, u.plan, u.pro_until, u.pro_granted_at,
                u.first_ai_save_at, u.referral_rewarded_at, COALESCE(a.apps, 0) AS apps, COALESCE(a.active_apps, 0) AS active_apps
         FROM users u LEFT JOIN a ON a.user_id = u.id
       )
       SELECT source, COUNT(*) AS signups,
              SUM(created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')) AS last7,
              SUM(created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')) AS last30,
              SUM(apps > 0 OR referral_rewarded_at IS NOT NULL) AS connected,
              SUM(first_ai_save_at IS NOT NULL) AS saved,
              SUM(apps >= 2) AS twoApps,
              SUM(active_apps >= 1) AS active,
              SUM(active_apps >= 2) AS active2,
              SUM(plan = 'pro') AS paid,
              SUM(plan != 'pro' AND pro_until > ${NOW_SQL} AND pro_granted_at IS NULL) AS invitePro,
              SUM(plan != 'pro' AND pro_until > ${NOW_SQL} AND pro_granted_at IS NOT NULL) AS grantedPro
       FROM u GROUP BY source ORDER BY signups DESC, source`
    )
    .all<SourceStats>();
  return results;
}
