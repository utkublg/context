// Google Drive backups (Pro). The user connects Drive once with the drive.file scope, which only
// lets Context see the files it creates. Every day (or week), the hourly cron writes a Markdown
// and a JSON export into a "Context Backups" folder and keeps the newest KEEP_BACKUPS of each.
// The refresh token is stored encrypted with TOKEN_ENCRYPTION_KEY.
import type { Env } from "./env";
import { exportJson, exportMarkdown } from "./export";
import { getPlan, listActive, NOW_SQL, PLAN_SQL } from "./memories";
import { exportThreads } from "./threads";
import { exportDigests } from "./digest";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const KEEP_BACKUPS = 30;
const FOLDER_NAME = "Context Backups";
const FOLDER_MIME = "application/vnd.google-apps.folder";
/** Requests to Google one hourly run may make when BACKUP_SUBREQUESTS isn't set: what Workers Free allows. */
const DEFAULT_SUBREQUESTS = 50;
/** The most requests to Google one backup in the hourly run may make. Most make 5 to 7. */
const MAX_REQUESTS = 10;
/** Database queries per backup. Free allows 1,000 per run besides the 50; Paid allows 10,000 of both together. */
const DB_QUERIES = 9;
/** Stored text the hourly run may be backing up at once. In memory it takes several times this, and a
 *  Worker has 128 MB. An account with more than this is backed up on its own. */
const MAX_BYTES_AT_ONCE = 8_000_000;
/** Accounts backed up at the same time in the hourly run. A Worker can have 6 connections open. */
const PARALLEL = 5;
/** A cron run is cut off after 15 minutes: no backup starts after 10, and each is given up after 3. */
const START_FOR_MS = 10 * 60_000;
const BACKUP_TIMEOUT_MS = 3 * 60_000;
/** This many failures in a row means Google is down, not the accounts: stop until next hour. */
const STOP_AFTER_FAILURES = 10;
/** Times a request is sent again after Google says to slow down. */
const RATE_LIMIT_RETRIES = 2;
const DRIVE = "https://www.googleapis.com/drive/v3";
/** "Back up now" is allowed once this often (each backup is about 7 Google API calls). */
export const BACKUP_NOW_COOLDOWN_MINUTES = 5;

export type Frequency = "daily" | "weekly";

export interface BackupInfo {
  account_email: string | null;
  frequency: Frequency;
  last_backup_at: string | null;
  last_error: string | null;
  needs_reconnect: number;
}

export const backupsAvailable = (env: Pick<Env, "TOKEN_ENCRYPTION_KEY">) => (env.TOKEN_ENCRYPTION_KEY ?? "").length >= 32;
export const backupRedirectUri = (env: Pick<Env, "PUBLIC_URL">) => `${env.PUBLIC_URL}/backup/google/callback`;

// --- Token encryption (AES-GCM, key = SHA-256 of TOKEN_ENCRYPTION_KEY) ----------------

async function aesKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptToken(secret: string, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), new TextEncoder().encode(token)));
  const all = new Uint8Array(iv.length + ct.length);
  all.set(iv);
  all.set(ct, iv.length);
  return btoa(String.fromCharCode(...all));
}

export async function decryptToken(secret: string, stored: string): Promise<string> {
  const all = Uint8Array.from(atob(stored), (c) => c.charCodeAt(0));
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, await aesKey(secret), all.slice(12));
  return new TextDecoder().decode(pt);
}

// --- Connection -----------------------------------------------------------------

export async function getBackup(db: D1Database, userId: string): Promise<BackupInfo | null> {
  return db
    .prepare(`SELECT account_email, frequency, last_backup_at, last_error, needs_reconnect FROM backups WHERE user_id = ?`)
    .bind(userId)
    .first<BackupInfo>();
}

/** Saves (or replaces) the Drive connection from the OAuth callback. */
export async function saveConnection(env: Env, userId: string, refreshToken: string, email: string | null): Promise<void> {
  const enc = await encryptToken(env.TOKEN_ENCRYPTION_KEY!, refreshToken);
  await env.DB.prepare(
    `INSERT INTO backups (user_id, account_email, refresh_token, created_at) VALUES (?1, ?2, ?3, ${NOW_SQL})
     ON CONFLICT (user_id) DO UPDATE SET account_email = ?2, refresh_token = ?3, needs_reconnect = 0, last_error = NULL,
       folder_id = CASE WHEN backups.account_email IS ?2 THEN backups.folder_id ELSE NULL END`
  )
    .bind(userId, email, enc)
    .run();
}

/** Minutes until "Back up now" can run again, or 0 if it can run now. */
export async function manualBackupWait(db: D1Database, userId: string): Promise<number> {
  const row = await db.prepare(`SELECT last_attempt_at FROM backups WHERE user_id = ?`).bind(userId).first<{ last_attempt_at: string | null }>();
  if (!row?.last_attempt_at) return 0;
  const left = Date.parse(row.last_attempt_at) + BACKUP_NOW_COOLDOWN_MINUTES * 60_000 - Date.now();
  return left > 0 ? Math.ceil(left / 60_000) : 0;
}

export async function setFrequency(db: D1Database, userId: string, frequency: Frequency): Promise<void> {
  await db.prepare(`UPDATE backups SET frequency = ? WHERE user_id = ?`).bind(frequency, userId).run();
}

/** Revokes Google's grant (best effort) and forgets the connection. Files already in Drive stay. */
export async function disconnect(env: Env, userId: string): Promise<void> {
  const row = await env.DB.prepare(`SELECT refresh_token FROM backups WHERE user_id = ?`).bind(userId).first<{ refresh_token: string }>();
  if (!row) return;
  if (backupsAvailable(env)) {
    try {
      const token = await decryptToken(env.TOKEN_ENCRYPTION_KEY!, row.refresh_token);
      await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token })
      });
    } catch (e) {
      console.error("revoking Drive token failed", e);
    }
  }
  await env.DB.prepare(`DELETE FROM backups WHERE user_id = ?`).bind(userId).run();
}

// --- Drive calls ------------------------------------------------------------------

class ReconnectNeeded extends Error {}

/** One account's share of the hourly run. "Back up now" goes without one. */
interface CronBackup {
  /** Requests to Google it may still make. */
  requestsLeft: number;
  deadline: AbortSignal;
}

/** Google's rate limits come as a 429, or as a 403 with a reason like "userRateLimitExceeded". */
const rateLimited = async (res: Response) => res.status === 429 || (res.status === 403 && /rate ?limit ?exceeded/i.test(await res.clone().text()));

/** fetch, which in the hourly run also keeps to the account's share, and waits when Google asks for it. */
async function google(url: string, init: RequestInit, cron?: CronBackup): Promise<Response> {
  if (!cron) return fetch(url, init);
  for (let retry = 0; ; retry++) {
    if (cron.requestsLeft <= 0) throw new Error("Too many requests for one backup");
    cron.requestsLeft--;
    const res = await fetch(url, { ...init, signal: cron.deadline });
    if (!(await rateLimited(res))) return res;
    await res.body?.cancel();
    if (retry >= RATE_LIMIT_RETRIES) throw new Error(`Google is limiting requests (${res.status})`);
    const seconds = Math.min(Number(res.headers.get("Retry-After")) || 2 ** (retry + 1), 30);
    await new Promise((done) => setTimeout(done, seconds * 1000 + Math.random() * 1000));
  }
}

async function accessToken(env: Env, refreshToken: string, cron?: CronBackup): Promise<string> {
  const init = {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: "refresh_token"
    })
  };
  const res = await google("https://oauth2.googleapis.com/token", init, cron);
  const body = await res.json<{ access_token?: string; error?: string }>();
  if (body.error === "invalid_grant") throw new ReconnectNeeded();
  if (!body.access_token) throw new Error(`Google token refresh failed (${res.status})`);
  return body.access_token;
}

async function drive(token: string, path: string, init: RequestInit = {}, cron?: CronBackup): Promise<Response> {
  const headers = { Authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) };
  const res = await google(path.startsWith("https://") ? path : `${DRIVE}${path}`, { ...init, headers }, cron);
  if (res.status === 401 || res.status === 403) {
    const text = await res.text();
    // A 403 for a missing scope (the user unticked Drive on Google's consent page) needs a reconnect too.
    if (res.status === 401 || /insufficient|scope|permission/i.test(text)) throw new ReconnectNeeded();
    throw new Error(`Google Drive refused the request (${res.status})`);
  }
  return res;
}

async function ensureFolder(token: string, folderId: string | null, cron?: CronBackup): Promise<string> {
  if (folderId) {
    const res = await drive(token, `/files/${encodeURIComponent(folderId)}?fields=id,trashed`, {}, cron);
    if (res.ok && !(await res.json<{ trashed?: boolean }>()).trashed) return folderId;
  }
  const res = await drive(token, `/files?fields=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME })
  }, cron);
  if (!res.ok) throw new Error(`Couldn't create the backup folder (${res.status})`);
  return (await res.json<{ id: string }>()).id;
}

async function upload(token: string, folderId: string, name: string, mime: string, content: string, cron?: CronBackup): Promise<void> {
  const boundary = `context${crypto.randomUUID().replace(/-/g, "")}`;
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    JSON.stringify({ name, parents: [folderId], mimeType: mime }) +
    `\r\n--${boundary}\r\nContent-Type: ${mime}; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
  const res = await drive(token, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", {
    method: "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body
  }, cron);
  await res.body?.cancel(); // an unread answer can hold on to one of the Worker's 6 connections
  if (!res.ok) throw new Error(`Upload failed (${res.status})`);
}

/** Deletes all but the newest KEEP_BACKUPS backups (each is a .md and a .json file). In the hourly
 *  run it deletes only as many as the account has requests left for; the next backup goes on. */
async function prune(token: string, folderId: string, cron?: CronBackup): Promise<void> {
  if (cron && cron.requestsLeft < 1) return;
  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const res = await drive(token, `/files?q=${q}&orderBy=createdTime desc&pageSize=200&fields=files(id)`, {}, cron);
  if (!res.ok) return;
  const { files } = await res.json<{ files: { id: string }[] }>();
  for (const f of files.slice(KEEP_BACKUPS * 2, KEEP_BACKUPS * 2 + 10)) {
    if (cron && cron.requestsLeft < 1) return;
    const deleted = await drive(token, `/files/${encodeURIComponent(f.id)}`, { method: "DELETE" }, cron);
    await deleted.body?.cancel();
  }
}

// --- Running backups ---------------------------------------------------------------

/** Pro accounts' backups (as b) whose turn it is. A failure waits 6 hours before the next try. */
const DUE = `b.needs_reconnect = 0
       AND (b.last_backup_at IS NULL OR b.last_backup_at <
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now', CASE b.frequency WHEN 'weekly' THEN '-167 hours' ELSE '-23 hours' END))
       AND (b.last_attempt_at IS NULL OR b.last_attempt_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-6 hours')
            OR b.last_attempt_at <= COALESCE(b.last_backup_at, ''))`;

/** Backs up one account now. Returns an error message, or null on success. The hourly run passes
 *  `cron`, and then an account that isn't due any more, because another run took it, is left alone. */
export async function backupUser(env: Env, userId: string, cron?: CronBackup): Promise<string | null> {
  if (!backupsAvailable(env)) return "Backups aren't set up on this server.";
  const db = env.DB;
  const row = await db
    .prepare(`SELECT refresh_token, folder_id FROM backups WHERE user_id = ?`)
    .bind(userId)
    .first<{ refresh_token: string; folder_id: string | null }>();
  if (!row) return "Google Drive isn't connected.";
  const claim = await db.prepare(`UPDATE backups AS b SET last_attempt_at = ${NOW_SQL} WHERE b.user_id = ?${cron ? ` AND ${DUE}` : ""}`).bind(userId).run();
  if (cron && !claim.meta.changes) return null;
  if ((await getPlan(db, userId)) !== "pro") return "Backups are part of Pro.";
  try {
    const token = await accessToken(env, await decryptToken(env.TOKEN_ENCRYPTION_KEY!, row.refresh_token), cron);
    const folderId = await ensureFolder(token, row.folder_id, cron);
    const memories = await listActive(db, userId);
    const now = new Date().toISOString();
    const stamp = now.slice(0, 16).replace("T", " ").replace(":", ".");
    // Markdown first: it's the one people open, and it can be pasted straight into Import.
    await upload(token, folderId, `Context backup ${stamp}.md`, "text/markdown", exportMarkdown(memories, now), cron);
    await upload(token, folderId, `Context backup ${stamp}.json`, "application/json", exportJson(memories, now, await exportThreads(db, userId), await exportDigests(db, userId)), cron);
    await prune(token, folderId, cron).catch((e) => {
      // Both files are saved by now, so in the hourly run this must not count as failed and upload them again.
      if (!cron || e instanceof ReconnectNeeded) throw e;
      console.error("deleting old backups failed", e);
    });
    await db
      .prepare(`UPDATE backups SET folder_id = ?, last_backup_at = ${NOW_SQL}, last_error = NULL WHERE user_id = ?`)
      .bind(folderId, userId)
      .run();
    return null;
  } catch (e) {
    const reconnect = e instanceof ReconnectNeeded;
    const message = reconnect
      ? "Context can no longer reach your Google Drive. Connect it again to restart backups."
      : "The last backup didn't go through. Context will try again in a few hours.";
    if (!reconnect) console.error("backup failed", e);
    await db.prepare(`UPDATE backups SET last_error = ?, needs_reconnect = ? WHERE user_id = ?`).bind(message, reconnect ? 1 : 0, userId).run();
    return message;
  }
}

/** Hourly cron: as many of the Pro accounts whose backup is due as fit in the run's requests and
 *  time, longest-waiting first. The rest are first in line next hour. */
export async function runBackups(env: Env): Promise<void> {
  if (!backupsAvailable(env)) return;
  const toGoogle = Number(env.BACKUP_SUBREQUESTS) || DEFAULT_SUBREQUESTS;
  const inAll = Math.max(toGoogle, 1000);
  const { results } = await env.DB.prepare(
    `SELECT q.user_id,
       (SELECT COALESCE(SUM(LENGTH(content) + 300), 0) FROM memories WHERE user_id = q.user_id AND status = 'active')
       + (SELECT COALESCE(SUM(LENGTH(body) + 100), 0) FROM checkpoints WHERE user_id = q.user_id) AS bytes
     FROM (SELECT b.user_id, b.last_attempt_at FROM backups b JOIN users u ON u.id = b.user_id
           WHERE ${DUE} AND u.id IN (SELECT id FROM users WHERE ${PLAN_SQL} = 'pro')
           ORDER BY b.last_attempt_at IS NOT NULL, b.last_attempt_at LIMIT ?) q
     ORDER BY q.last_attempt_at IS NOT NULL, q.last_attempt_at`
  )
    // 5 requests is the least a backup makes.
    .bind(Math.floor(Math.min(toGoogle / 5, inAll / (5 + DB_QUERIES))))
    .all<{ user_id: string; bytes: number }>();
  // What is spent, plus the most that the backups now running can still spend.
  let requests = 0;
  let queries = 1;
  let bytes = 0;
  let failures = 0;
  const fits = (size: number) =>
    requests + MAX_REQUESTS <= toGoogle &&
    requests + MAX_REQUESTS + queries + DB_QUERIES <= inAll &&
    (bytes === 0 || bytes + size <= MAX_BYTES_AT_ONCE);
  const backUp = async (userId: string, size: number) => {
    const cron: CronBackup = { requestsLeft: MAX_REQUESTS, deadline: AbortSignal.timeout(BACKUP_TIMEOUT_MS) };
    requests += MAX_REQUESTS;
    queries += DB_QUERIES;
    bytes += size;
    const error = await backupUser(env, userId, cron).catch((e) => (console.error("backup failed", e), "failed"));
    failures = error ? failures + 1 : 0;
    requests -= cron.requestsLeft;
    bytes -= size;
  };
  const end = Date.now() + START_FOR_MS;
  const running = new Set<Promise<void>>();
  for (const b of results) {
    while (running.size > 0 && (running.size >= PARALLEL || !fits(b.bytes))) await Promise.race(running);
    if (!fits(b.bytes) || failures >= STOP_AFTER_FAILURES || Date.now() >= end) break;
    const p: Promise<void> = backUp(b.user_id, b.bytes).finally(() => running.delete(p));
    running.add(p);
  }
  await Promise.all(running);
}
