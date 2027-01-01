import { projectFacts, handoffStats, pinStatement } from "./handoffs";
import { Hono, type Context } from "hono";
import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import type { Env, AuthProps } from "./env";
import { sourceLabel } from "./mcp";
import { IMPORT_PROMPT, parseImport } from "./importer";
import { exportJson, exportMarkdown } from "./export";
import {
  carriedCheckpoint,
  deleteThread,
  exportThreads,
  getCheckpoints,
  getThread,
  listThreads,
  setThreadStatus
} from "./threads";
import { searchThreads } from "./thread-search";
import { digestWeeks, exportDigests, getDigest } from "./digest";
import { withinLimit } from "./ratelimit";
import {
  bumpSessionVersion,
  CATEGORIES,
  confirmMemory,
  deleteUserData,
  filterMemories,
  forgetMemory,
  getActive,
  getPlan,
  getSessionVersion,
  insertMemories,
  onlyNew,
  MAX_CONTENT,
  limitMessage,
  listActive,
  listHistory,
  restoreMemory,
  updateMemory,
  writeAllowance,
  PLAN_SQL,
  type Category,
  type Memory
} from "./memories";
import { clearSessionCookie, createSessionCookie, readSession, SESSION_COOKIE } from "./session";
import reviewLogin, { reviewerChoicePage, wantsReviewerChoice } from "./review-login"; // TEMPORARY: reviewer sign-in, see the file
import {
  accountDeletedPage,
  accountPage,
  cleanupPage,
  conflictsPage,
  connectPage,
  consentPage,
  docsPage,
  editMemoryPage,
  errorPage,
  historyPage,
  importCheckResult,
  importPage,
  importResultPage,
  invitePage,
  landingPage,
  listPage,
  listPart,
  memoriesPage,
  memoryCard,
  NEXT_PART,
  notFoundPage,
  IMPORT_CHECK_FAILED,
  threadPage,
  threadsPage,
  privacyPage,
  statsPage,
  supportPage,
  termsPage,
  welcomePage,
  type Site
} from "./views";
import { ICON_SVG } from "./icon";
import { newReferralCode, referralCode, referralStats, REFERRAL_CODE, rewardReferral } from "./referrals";
import { contextWindowPage, continueInNewChatPage, exportViewerPage, toolsIndexPage } from "./tool-pages";
import { isPersonViewing, isTrackedPage, LANDING_COOKIE, pageStats, recordView, signupPage, STATIC_PUBLIC_PAGES, validPage } from "./pages";
import { activeUsers, firstConnectedAt, funnelStats, recordConnect, recordInstructions, setupProgress, SOURCE_COOKIE, visitSource } from "./funnel";
import { billingEnabled, cancelSubscription, createCheckout, createPortal, syncSubscription, verifyWebhook } from "./stripe";
import { canImport, CURIOUS_PROMPT } from "./importer";
import { needsOffer, proLink, proPlace, proStats, recordPro } from "./pro-interest";
import { appGuide, articleIndexPage, articlePage, setFooter, setupDone, setupSignature, SITE_URL, whatAiKnowsPage } from "./views";
import { ARTICLES, articlePath, findArticle } from "./content";
import api from "./api";
import { createApiKey, listApiKeys, revokeApiKey } from "./apikeys";
import {
  backupRedirectUri,
  backupsAvailable,
  backupUser,
  disconnect as disconnectBackup,
  DRIVE_SCOPE,
  getBackup,
  saveConnection,
  manualBackupWait,
  setFrequency
} from "./backup";
import {
  applyMerges,
  applySuggestion,
  cleanupAvailable,
  cleanupSettings,
  cleanupUser,
  countPending,
  dismissSuggestion,
  findImportConflicts,
  keepFromConflict,
  MANUAL_COOLDOWN_MINUTES,
  pendingSuggestions,
  setCleanupAuto
} from "./cleanup";

type Ctx = Context<{ Bindings: Env; Variables: { userId: string } }>;

const app = new Hono<{ Bindings: Env; Variables: { userId: string } }>();

// Session cookies are SameSite=Lax, so other sites can't POST with them. Checking Origin
// on every POST is a cheap second layer against cross-site form submissions.
app.use("*", async (c, next) => {
  if (c.req.method === "POST") {
    const origin = c.req.header("Origin");
    if (origin && origin !== new URL(c.env.PUBLIC_URL).origin) return c.text("Bad origin", 403);
  }
  await next();
});

// The footer names the company and links the source code on every page.
app.use("*", async (c, next) => {
  setFooter(c.env.COMPANY_NAME, c.env.SOURCE_URL);
  await next();
});

const site = (c: Ctx): Site => ({
  company: c.env.COMPANY_NAME,
  email: c.env.SUPPORT_EMAIL,
  mcpUrl: `${c.env.PUBLIC_URL}/mcp`,
  source: c.env.SOURCE_URL
});

const readCookie = (c: Ctx, name: string) =>
  c.req
    .header("Cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${name}=`))
    ?.slice(name.length + 1);

// First touch: remember where a visitor came from (a link tag or the referring site) until they
// sign up (see the Google callback). Sign-in itself bounces through Google, so it's skipped.
app.use("*", async (c, next) => {
  await next();
  const path = c.req.path;
  if (c.req.method !== "GET" || path === "/login" || /^\/(auth|backup|api)\//.test(path) || readCookie(c, SOURCE_COOKIE)) return;
  const source = visitSource(c.req.url, c.req.header("Referer"), c.env.PUBLIC_URL);
  if (!source) return;
  c.res = new Response(c.res.body, c.res);
  c.res.headers.append("Set-Cookie", `${SOURCE_COOKIE}=${source}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${30 * 86400}`);
});

// Page attribution (src/pages.ts): counts a view of a public page by a signed-out person, and
// remembers the first such page until they sign up. Signed-in users and bots aren't counted.
app.use("*", async (c, next) => {
  await next();
  const path = c.req.path;
  if (c.req.method !== "GET" || c.res.status !== 200 || !isTrackedPage(path)) return;
  if (readCookie(c, SESSION_COOKIE) || !isPersonViewing(c.req.header("User-Agent"), c.req.header("Sec-Purpose") ?? c.req.header("Purpose"))) return;
  c.executionCtx.waitUntil(recordView(c.env.DB, path).catch(() => {}));
  if (validPage(readCookie(c, LANDING_COOKIE))) return;
  c.res = new Response(c.res.body, c.res);
  c.res.headers.append("Set-Cookie", `${LANDING_COOKIE}=${encodeURIComponent(path)}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${30 * 86400}`);
});

// REST API for personal API keys (Pro). Authenticated by the key, never by the session cookie.
app.route("/api/v1", api);

// --- Public pages (directory listings link here, so no sign-in) ----------------------

app.get("/docs", (c) => c.html(docsPage(site(c))));
app.get("/privacy", (c) => c.html(privacyPage(site(c))));
app.get("/terms", (c) => c.html(termsPage(site(c))));
app.get("/support", (c) => c.html(supportPage(site(c))));
app.get("/tools", (c) => c.html(toolsIndexPage()));
app.get("/tools/context-window", (c) => c.html(contextWindowPage()));
app.get("/tools/continue-in-new-chat", (c) => c.html(continueInNewChatPage()));
app.get("/tools/chatgpt-export-viewer", (c) => c.html(exportViewerPage()));
app.get("/what-ai-knows", (c) => c.html(whatAiKnowsPage(CURIOUS_PROMPT)));

// Guides and blog posts (src/content). An unknown slug falls through to the 404 page.
app.get("/guides", (c) => c.html(articleIndexPage("guide", ARTICLES.filter((a) => a.kind === "guide"))));
app.get("/blog", (c) => c.html(articleIndexPage("post", ARTICLES.filter((a) => a.kind === "post"))));
app.get("/guides/:slug", async (c, next) => {
  const article = findArticle("guide", c.req.param("slug"));
  return article ? c.html(articlePage(article)) : next();
});
app.get("/blog/:slug", async (c, next) => {
  const article = findArticle("post", c.req.param("slug"));
  return article ? c.html(articlePage(article)) : next();
});

app.get("/sitemap.xml", (c) => {
  const day = (d: string) => `<lastmod>${d}</lastmod>`;
  const urls = [
    ...STATIC_PUBLIC_PAGES.map((p) => `<url><loc>${SITE_URL}${p}</loc></url>`),
    ...ARTICLES.map((a) => `<url><loc>${SITE_URL}${articlePath(a)}</loc>${day(a.updated ?? a.published)}</url>`)
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
  return c.body(xml, 200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" });
});

app.get("/robots.txt", (c) =>
  c.text(`User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`, 200, { "Cache-Control": "public, max-age=86400" })
);
// The commit that's deployed, so anyone can check the running code against the public repo.
// scripts/deploy.sh sets GIT_COMMIT and refuses to deploy uncommitted changes.
app.get("/version", (c) => {
  const commit = c.env.GIT_COMMIT || "unknown";
  const source = c.env.SOURCE_URL
    ? { source: c.env.SOURCE_URL, tree: commit === "unknown" ? c.env.SOURCE_URL : `${c.env.SOURCE_URL}/tree/${commit}` }
    : {};
  return c.json({ commit, ...source }, 200, { "Cache-Control": "no-store" });
});

// Invite links. The code waits in a cookie until the friend signs up (see the Google callback).
const REF_COOKIE = "__Host-context-ref";
app.get("/r/:code", (c) => {
  const code = c.req.param("code").toLowerCase();
  if (REFERRAL_CODE.test(code)) {
    c.header("Set-Cookie", `${REF_COOKIE}=${code}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${30 * 86400}`);
  }
  return c.redirect("/");
});

// OpenAI's plugin dashboard proves we own the domain by fetching this token (plain text).
// Set OPENAI_APPS_CHALLENGE to the token it shows; unset, this is a normal 404.
app.get("/.well-known/openai-apps-challenge", (c, next) =>
  c.env.OPENAI_APPS_CHALLENGE ? c.text(c.env.OPENAI_APPS_CHALLENGE) : next()
);
// Google Connected Console does the same at its own path, with GOOGLE_CONNECTED_APPS_CHALLENGE.
app.get("/.well-known/google-connected-apps", (c, next) =>
  c.env.GOOGLE_CONNECTED_APPS_CHALLENGE ? c.text(c.env.GOOGLE_CONNECTED_APPS_CHALLENGE) : next()
);
// Meta's Muse Connector Platform fetches /.well-known/muse-challenge/<token> and expects the line
// "muse-challenge=<token>" as plain text. Set MUSE_CHALLENGE to that line; other tokens get a 404.
app.get("/.well-known/muse-challenge/:token", (c, next) =>
  c.env.MUSE_CHALLENGE && c.env.MUSE_CHALLENGE === `muse-challenge=${c.req.param("token")}`
    ? c.text(c.env.MUSE_CHALLENGE)
    : next()
);
// The official MCP Registry checks we own the domain (for the name com.keepyourcontext/context)
// by fetching this public key. Set MCP_REGISTRY_AUTH to the "v=MCPv1; k=ed25519; p=..." line.
app.get("/.well-known/mcp-registry-auth", (c, next) =>
  c.env.MCP_REGISTRY_AUTH ? c.text(c.env.MCP_REGISTRY_AUTH) : next()
);

app.get("/icon.svg", (c) =>
  c.body(ICON_SVG, 200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" })
);

// Stripe tells us about subscription changes here. Signed by Stripe, so no session or Origin.
// A thrown error returns 500, and Stripe retries the event later.
app.post("/stripe/webhook", async (c) => {
  if (!billingEnabled(c.env) || !c.env.STRIPE_WEBHOOK_SECRET) return c.body(null, 404);
  const body = await c.req.text();
  if (!(await verifyWebhook(c.env.STRIPE_WEBHOOK_SECRET, body, c.req.header("Stripe-Signature")))) {
    return c.text("Bad signature", 400);
  }
  const event = JSON.parse(body) as { type: string; data: { object: Record<string, any> } };
  const obj = event.data.object;
  if (event.type === "checkout.session.completed" && obj.mode === "subscription" && obj.subscription) {
    await syncSubscription(c.env, String(obj.subscription), obj.client_reference_id ?? undefined);
  } else if (event.type.startsWith("customer.subscription.")) {
    await syncSubscription(c.env, String(obj.id));
  }
  return c.body(null, 200);
});

// Looks up the signed-in user. A session whose version no longer matches the DB's
// current session_version was revoked (/logout bumps it) and is treated like a missing cookie.
async function sessionUser(c: Ctx): Promise<string | null> {
  const session = await readSession(c.env.SESSION_SECRET, c.req.raw);
  if (!session) return null;
  const current = await getSessionVersion(c.env.DB, session.userId);
  return session.sessionVersion === current ? session.userId : null;
}

// --- Google sign-in ------------------------------------------------------------

const LOGIN_COOKIE = "__Host-context-login";

// Only same-site relative paths, so /login?next= can't bounce users to another site.
// Backslashes are rejected too: browsers normalize a leading "/\" to "//" for http(s) URLs,
// which would otherwise let "/\evil.com" slip past the "//" check above and redirect off-site.
const safeNext = (next: string | undefined) =>
  next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "/";

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

app.get("/login", async (c) => {
  const state = crypto.randomUUID();
  // PKCE: the code Google returns is useless without this verifier, which never leaves our cookie.
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const next = safeNext(c.req.query("next"));
  // The page the visitor clicked sign-in on, for /stats (recorded only if this creates an account).
  const from = signupPage(next, c.req.header("Referer"), c.env.PUBLIC_URL);

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", c.env.GOOGLE_CLIENT_ID);
  url.searchParams.set("redirect_uri", `${c.env.PUBLIC_URL}/auth/google/callback`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  c.header(
    "Set-Cookie",
    `${LOGIN_COOKIE}=${state}|${verifier}|${encodeURIComponent(next)}|${encodeURIComponent(from)}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=600`
  );
  return c.redirect(url.toString());
});

interface GoogleIdToken {
  iss: string;
  aud: string;
  sub: string;
  email?: string;
  email_verified?: boolean;
  exp: number;
}

app.get("/auth/google/callback", async (c) => {
  const cookie = readCookie(c, LOGIN_COOKIE);
  const [expectedState, verifier, encodedNext, encodedFrom] = cookie?.split("|") ?? [];
  const code = c.req.query("code");
  if (!code || !expectedState || !verifier || c.req.query("state") !== expectedState) {
    return c.html(errorPage("Sign-in expired or was started in another browser. Please try again."), 400);
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: c.env.GOOGLE_CLIENT_ID,
      client_secret: c.env.GOOGLE_CLIENT_SECRET,
      code,
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: `${c.env.PUBLIC_URL}/auth/google/callback`
    })
  });
  const { id_token } = await tokenRes.json<{ id_token?: string }>();
  if (!id_token) return c.html(errorPage("Google sign-in failed."), 400);

  // The ID token came straight from Google's token endpoint over TLS, authenticated with our
  // client secret, so OpenID Connect allows trusting it without re-checking the signature.
  // We still check it was issued to us, by Google, and hasn't expired.
  const claims = JSON.parse(
    atob(id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))
  ) as GoogleIdToken;
  const validIssuer = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
  if (!validIssuer || claims.aud !== c.env.GOOGLE_CLIENT_ID || claims.exp < Date.now() / 1000) {
    return c.html(errorPage("Google sign-in could not be verified."), 400);
  }
  if (!claims.email || !claims.email_verified) {
    return c.html(landingPage(site(c), "Your Google account needs a verified email address."), 403);
  }

  const email = claims.email.toLowerCase();
  if (c.env.OPEN_SIGNUP !== "true") {
    const allowed = (c.env.ALLOWED_EMAILS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!allowed.includes(email)) {
      return c.html(landingPage(site(c), `${email} isn't on this Context's allowlist yet.`), 403);
    }
  }

  // A new account records who invited it and where it came from (an existing one keeps its own).
  const ref = readCookie(c, REF_COOKIE) ?? "";
  const source = readCookie(c, SOURCE_COOKIE);
  // Which page led here: the page sign-in was clicked on, and the first public page seen (or,
  // without one, the same label: an AI app's connect flow, or straight to sign-in).
  // A sign-in started before this was deployed has no page in its cookie: both stay null.
  const signupFrom = validPage(encodedFrom);
  const landing = validPage(readCookie(c, LANDING_COOKIE)) ?? signupFrom;
  const user = await c.env.DB.prepare(
    `INSERT INTO users (id, google_sub, email, referral_code, referred_by, source, landing_page, signup_page)
     VALUES (?1, ?2, ?3, ?4, (SELECT id FROM users WHERE referral_code = ?5),
             COALESCE((SELECT 'invite' FROM users WHERE referral_code = ?5), ?6), ?7, ?8)
     ON CONFLICT (google_sub) DO UPDATE SET email = excluded.email
     RETURNING id`
  )
    .bind(
      crypto.randomUUID(),
      claims.sub,
      email,
      newReferralCode(),
      REFERRAL_CODE.test(ref) ? ref : null,
      source && /^[a-z0-9.-]{1,40}$/.test(source) ? source : "direct",
      landing,
      signupFrom
    )
    .first<{ id: string }>();

  const sessionVersion = (await getSessionVersion(c.env.DB, user!.id)) ?? 0;
  const headers = new Headers({ Location: safeNext(decodeURIComponent(encodedNext ?? "")) });
  headers.append("Set-Cookie", await createSessionCookie(c.env.SESSION_SECRET, user!.id, sessionVersion));
  headers.append("Set-Cookie", `${LOGIN_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`);
  if (ref) headers.append("Set-Cookie", `${REF_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`);
  if (source) headers.append("Set-Cookie", `${SOURCE_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`);
  if (readCookie(c, LANDING_COOKIE)) headers.append("Set-Cookie", `${LANDING_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`);
  return new Response(null, { status: 302, headers });
});

app.route("/", reviewLogin); // TEMPORARY: reviewer sign-in, see src/review-login.ts

app.post("/logout", async (c) => {
  // Bump the user's session_version so this cookie (and any other copy of it) stops
  // verifying, instead of just clearing it client-side.
  const session = await readSession(c.env.SESSION_SECRET, c.req.raw);
  if (session) await bumpSessionVersion(c.env.DB, session.userId);
  c.header("Set-Cookie", clearSessionCookie);
  // "Not you?" on the consent page: sign in again and come back to the same connection.
  const next = String((await c.req.parseBody()).next ?? "");
  return c.redirect(next ? `/login?next=${encodeURIComponent(safeNext(next))}` : "/");
});

// --- MCP OAuth: the page Claude/ChatGPT send the user to when connecting ------------

async function userEmail(db: D1Database, userId: string): Promise<string> {
  const row = await db.prepare(`SELECT email FROM users WHERE id = ?`).bind(userId).first<{ email: string }>();
  return row?.email ?? "you";
}

async function oauthErrorResponse(c: Ctx, error: unknown): Promise<Response> {
  if (error instanceof AuthorizationError && error.redirectUri) {
    const redirect = new URL(error.redirectUri);
    redirect.searchParams.set("error", error.code);
    redirect.searchParams.set("error_description", error.description);
    if (error.state) redirect.searchParams.set("state", error.state);
    if (error.issuer) redirect.searchParams.set("iss", error.issuer);
    return c.redirect(redirect.href);
  }
  if (error instanceof AuthorizationError) return c.html(errorPage(error.description), 400);
  if (error instanceof CimdFetchError) return c.html(errorPage("This app could not be verified."), 400);
  throw error;
}

app.get("/authorize", async (c) => {
  const oauth = c.env.OAUTH_PROVIDER;
  try {
    const request = await oauth.parseAuthRequest(c.req.raw);
    const userId = await sessionUser(c);
    if (!userId) {
      const here = new URL(c.req.url);
      const next = here.pathname + here.search;
      // TEMPORARY: Muse's reviewers need a way past Google sign-in (src/review-login.ts).
      if (wantsReviewerChoice(c.env, request.clientId, request.redirectUri)) return c.html(reviewerChoicePage(next));
      return c.redirect(`/login?next=${encodeURIComponent(next)}`);
    }
    const client = await oauth.lookupClient(request.clientId);
    if (!client) return c.html(errorPage("Unknown app."), 400);

    // Skip the consent screen for an app this user already approved in this browser.
    const remember = { secret: c.env.SESSION_SECRET, subject: userId };
    if (await oauth.isConsentRemembered(c.req.raw, request, remember)) {
      const { redirectTo } = await oauth.completeAuthorization({
        request,
        userId,
        metadata: { clientName: client.clientName },
        scope: request.scope,
        props: { userId, clientName: sourceLabel(client.clientName) } satisfies AuthProps
      });
      await recordConnect(c.env.DB, userId, sourceLabel(client.clientName));
      return c.redirect(redirectTo);
    }

    const consent = await oauth.beginConsent(request);
    consent.headers.set("Content-Type", "text/html; charset=utf-8");
    const here = new URL(c.req.url);
    const body = await consentPage(client, request, consent.handle, await userEmail(c.env.DB, userId), here.pathname + here.search, canImport(sourceLabel(client.clientName)));
    return new Response(body.toString(), { headers: consent.headers });
  } catch (error) {
    return oauthErrorResponse(c, error);
  }
});

app.post("/authorize", async (c) => {
  const oauth = c.env.OAUTH_PROVIDER;
  const userId = await sessionUser(c);
  if (!userId) return c.html(errorPage("Your session expired. Start connecting again from your AI app."), 401);
  try {
    const form = await c.req.formData();
    const handle = String(form.get("handle"));
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(c.req.raw, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(c.req.raw, handle, {
      remember: { secret: c.env.SESSION_SECRET, subject: userId }
    });
    const client = await oauth.lookupClient(approved.request.clientId);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId,
      metadata: { clientName: client?.clientName },
      scope: approved.request.scope,
      props: { userId, clientName: sourceLabel(client?.clientName) } satisfies AuthProps
    });
    // Connecting a first AI app is what earns an invited user (and their inviter) free Pro.
    await rewardReferral(c.env.DB, userId);
    await recordConnect(c.env.DB, userId, sourceLabel(client?.clientName));
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    return oauthErrorResponse(c, error);
  }
});

// --- The memory UI (signed-in only) ------------------------------------------------

const INVITE_SEEN_COOKIE = "__Host-context-invite-seen";
const SETUP_HIDDEN_COOKIE = "__Host-context-setup-hidden";

app.get("/", async (c) => {
  const userId = await sessionUser(c);
  if (!userId) return c.html(landingPage(site(c), undefined, !!readCookie(c, REF_COOKIE)));
  // Only a plain visit: not a search, or the setup checklist reloading or picking an app.
  if (!new URL(c.req.url).search && billingEnabled(c.env) && (await needsOffer(c.env.DB, userId))) return c.redirect("/welcome");
  const query = (c.req.query("q") ?? "").trim().slice(0, 200);
  const [memories, code, connectedAt, pending, progress, work] = await Promise.all([
    listActive(c.env.DB, userId),
    referralCode(c.env.DB, userId),
    firstConnectedAt(c.env.DB, userId),
    pendingSuggestions(c.env.DB, userId, "all"),
    setupProgress(c.env.DB, userId),
    query ? [] : listThreads(c.env.DB, userId, "active", 3)
  ]);
  const conflictCount = pending.filter((s) => s.kind === "conflict").length;
  const cleanupCount = pending.length - conflictCount;
  // Right after their first AI app connects, the invite link shows once at the top (the cookie
  // remembers it was seen); otherwise it's a small card at the bottom.
  const justConnected =
    !!connectedAt && connectedAt > new Date(Date.now() - 7 * 86400_000).toISOString() && !readCookie(c, INVITE_SEEN_COOKIE);
  if (justConnected) c.header("Set-Cookie", `${INVITE_SEEN_COOKIE}=1; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${365 * 86400}`, { append: true });
  const invite = { link: `${c.env.PUBLIC_URL}/r/${code}`, justConnected };
  // The setup checklist shows until every step is done or the user hides it (and never during a search).
  // The reload that ticks off the last step (?from=setup) shows the "you're set up" card instead, once.
  const state = { ...progress, memories: memories.length };
  const done = setupDone(state);
  const setup =
    !query && !done && !readCookie(c, SETUP_HIDDEN_COOKIE)
      ? { ...state, chosen: appGuide(c.req.query("app"))?.id, mcpUrl: `${c.env.PUBLIC_URL}/mcp` }
      : undefined;
  const finished: [string, string] | undefined =
    done && c.req.query("from") === "setup" ? [progress.apps[0].app, progress.apps[1].app] : undefined;
  return c.html(memoriesPage(filterMemories(memories, query), { query, total: memories.length, invite, cleanupCount, conflictCount, setup, finished, extras: { work, apps: progress.apps } }));
});

// Private funnel numbers. Anyone not in ADMIN_EMAILS gets the normal 404.
app.get("/stats", async (c) => {
  const userId = await sessionUser(c);
  const admins = (c.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!userId || !admins.includes(await userEmail(c.env.DB, userId))) return c.html(notFoundPage(!!userId), 404);
  c.header("Cache-Control", "no-store");
  // Pages over the last 7, 30 or 90 days, or all time (?days=all).
  const q = c.req.query("days");
  const days = q === "all" ? null : [7, 90].includes(Number(q)) ? Number(q) : 30;
  const [rows, active, pages, handoffs, pro] = await Promise.all([funnelStats(c.env.DB), activeUsers(c.env.DB), pageStats(c.env.DB, days), handoffStats(c.env.DB), proStats(c.env.DB)]);
  return c.html(statsPage(rows, active, { days, rows: pages }, handoffs, pro));
});

// --- Pro: the plans page, and links to Pro (src/pro-interest.ts) ---------------------

const count = (c: Ctx, work: Promise<void>) => c.executionCtx.waitUntil(work.catch((e) => console.error("pro event failed", e)));
const looksLikePerson = (c: Ctx) => isPersonViewing(c.req.header("User-Agent"), c.req.header("Sec-Purpose") ?? c.req.header("Purpose"));

// Every link to Pro goes through here, so /stats can say which ones get clicked.
app.get("/pro", async (c) => {
  const userId = await sessionUser(c);
  const from = proPlace(c.req.query("from"));
  if (from && looksLikePerson(c)) count(c, recordPro(c.env.DB, userId, "link", from));
  c.header("Cache-Control", "no-store");
  // Back through here after sign-in, so the click also counts for the account.
  if (!userId) return c.redirect(`/login?next=${encodeURIComponent(from ? proLink(from) : "/account")}`);
  return c.redirect("/account");
});

// The choice between Free and Pro, shown once, on the first visit to the home page. Never part of
// connecting an AI app: OpenAI doesn't allow plugins to show plans or promote upgrades.
app.get("/welcome", requireUser, async (c) => {
  const userId = c.get("userId");
  if (!billingEnabled(c.env) || (await getPlan(c.env.DB, userId)) === "pro") return c.redirect("/");
  // Waited for: if this weren't saved, the home page would send them straight back here.
  await recordPro(c.env.DB, userId, "offer", "welcome");
  c.header("Cache-Control", "no-store");
  return c.html(welcomePage());
});

app.post("/welcome/free", requireUser, async (c) => {
  count(c, recordPro(c.env.DB, c.get("userId"), "free", "welcome"));
  return c.redirect("/", 303);
});

async function requireUser(c: Ctx, next: () => Promise<void>) {
  const userId = await sessionUser(c);
  // A page's background request can't follow the redirect to Google; the page says to sign in instead.
  if (!userId && isFragment(c)) return c.body(null, 401);
  if (!userId) return c.redirect(`/login?next=${encodeURIComponent(new URL(c.req.url).pathname)}`);
  c.set("userId", userId);
  await next();
}
app.use("/import", requireUser);
app.use("/import/check", requireUser);
app.use("/conflicts", requireUser);
app.use("/conflicts/*", requireUser);
app.use("/work", requireUser);
app.use("/work/*", requireUser);
app.use("/connect", requireUser);
app.use("/memories/*", requireUser);
app.use("/export/*", requireUser);
app.use("/account", requireUser);
app.use("/account/*", requireUser);
app.use("/billing/*", requireUser);
app.use("/history", requireUser);
app.use("/history/*", requireUser);
app.use("/invite", requireUser);
app.use("/backup/*", requireUser);
app.use("/cleanup", requireUser);
app.use("/cleanup/*", requireUser);
app.use("/setup/*", requireUser);

// The setup checklist asks this when the tab comes back into view, and reloads if a step changed.
app.get("/setup/status", async (c) => {
  const userId = c.get("userId");
  const [progress, count] = await Promise.all([
    setupProgress(c.env.DB, userId),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM memories WHERE user_id = ? AND status = 'active'`).bind(userId).first<{ n: number }>()
  ]);
  c.header("Cache-Control", "no-store");
  return c.text(setupSignature({ ...progress, memories: count?.n ?? 0 }));
});

// "I've added it": the user pasted Context's note into this app's custom instructions.
app.post("/setup/instructions", async (c) => {
  const app = String((await c.req.parseBody()).app ?? "").slice(0, 40);
  if (app) await recordInstructions(c.env.DB, c.get("userId"), app);
  return c.redirect("/#setup", 303);
});

app.post("/setup/hide", (c) => {
  c.header("Set-Cookie", `${SETUP_HIDDEN_COOKIE}=1; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${365 * 86400}`);
  return c.redirect("/", 303);
});

interface AccountRow {
  id: string;
  email: string;
  /** The plan they get, counting free Pro from referrals. */
  plan: "free" | "pro";
  /** What they pay for. */
  paid_plan: "free" | "pro";
  pro_until: string | null;
  bonus_days: number;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  history_until: string | null;
  active: number;
  history: number;
}

async function account(db: D1Database, userId: string): Promise<AccountRow> {
  return (await db
    .prepare(
      `SELECT u.id, u.email, ${PLAN_SQL} AS plan, u.plan AS paid_plan, u.pro_until, u.bonus_days, u.stripe_customer_id, u.stripe_subscription_id, u.history_until,
              COALESCE(SUM(m.status = 'active'), 0) AS active, COALESCE(SUM(m.status != 'active'), 0) AS history
       FROM users u LEFT JOIN memories m ON m.user_id = u.id WHERE u.id = ? GROUP BY u.id`
    )
    .bind(userId)
    .first<AccountRow>())!;
}

async function renderAccount(c: Ctx, error?: string, extra: { newKey?: string; notice?: string } = {}) {
  const userId = c.get("userId");
  const [a, keys, backup, cleanup, pending] = await Promise.all([
    account(c.env.DB, userId),
    listApiKeys(c.env.DB, userId),
    getBackup(c.env.DB, userId),
    cleanupSettings(c.env.DB, userId),
    countPending(c.env.DB, userId)
  ]);
  return accountPage(
    {
      email: a.email,
      plan: a.plan,
      paid: a.paid_plan === "pro",
      proUntil: a.pro_until,
      bonusDays: a.bonus_days,
      active: a.active,
      history: a.history,
      historyUntil: a.history_until,
      billing: billingEnabled(c.env),
      canManage: !!a.stripe_customer_id,
      upgraded: c.req.query("upgraded") === "1",
      keys,
      newKey: extra.newKey,
      mcpUrl: `${c.env.PUBLIC_URL}/mcp`,
      backup,
      backupsAvailable: backupsAvailable(c.env),
      cleanup: { available: cleanupAvailable(c.env), ...cleanup, pending },
      notice: extra.notice ?? NOTICES[c.req.query("done") ?? ""]
    },
    error
  );
}

// Short results of actions that redirect back to /account (?done=...).
const NOTICES: Record<string, string> = {
  "backup-connected": "Google Drive is connected. Your first backup is in the “Context Backups” folder.",
  "backup-saved": "Backup saved to Google Drive.",
  "backup-disconnected": "Google Drive is disconnected. Your existing backups are still in your Drive.",
  "backup-frequency": "Backup schedule saved.",
  "cleanup-saved": "Cleanup setting saved.",
  "key-deleted": "API key deleted. Anything using it has lost access."
};

app.get("/account", async (c) => {
  if (billingEnabled(c.env) && c.req.query("upgraded") !== "1" && looksLikePerson(c) && (await getPlan(c.env.DB, c.get("userId"))) === "free") {
    count(c, recordPro(c.env.DB, c.get("userId"), "account", "account"));
  }
  return c.html(await renderAccount(c));
});

// --- Pro tools: API keys --------------------------------------------------------

app.post("/account/keys", async (c) => {
  const name = String((await c.req.formData()).get("name") ?? "");
  const result = await createApiKey(c.env.DB, c.get("userId"), name);
  if (result === "not-pro") return c.redirect("/account", 303);
  if (result === "limit") return c.html(await renderAccount(c, undefined, { notice: "You have the most keys allowed (10). Delete one first." }), 400);
  c.header("Cache-Control", "no-store");
  return c.html(await renderAccount(c, undefined, { newKey: result.key }));
});

app.post("/account/keys/:id/revoke", async (c) => {
  await revokeApiKey(c.env.DB, c.get("userId"), c.req.param("id"));
  return c.redirect("/account?done=key-deleted#api-keys", 303);
});

// --- Pro tools: Google Drive backups -----------------------------------------------

const DRIVE_COOKIE = "__Host-context-drive";

app.get("/backup/google/connect", async (c) => {
  const a = await account(c.env.DB, c.get("userId"));
  if (a.plan !== "pro" || !backupsAvailable(c.env)) return c.redirect("/account", 303);
  const state = crypto.randomUUID();
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", c.env.GOOGLE_CLIENT_ID);
  url.searchParams.set("redirect_uri", backupRedirectUri(c.env));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", `openid email ${DRIVE_SCOPE}`);
  // offline + consent: Google only returns a refresh token (needed for the nightly backup) this way.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("login_hint", a.email);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  c.header("Set-Cookie", `${DRIVE_COOKIE}=${state}|${verifier}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=600`);
  return c.redirect(url.toString());
});

app.get("/backup/google/callback", async (c) => {
  const userId = c.get("userId");
  const [expectedState, verifier] = readCookie(c, DRIVE_COOKIE)?.split("|") ?? [];
  c.header("Set-Cookie", `${DRIVE_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`);
  if (c.req.query("error")) return c.redirect("/account", 303); // the user said no on Google's page
  const code = c.req.query("code");
  if (!code || !expectedState || !verifier || c.req.query("state") !== expectedState) {
    return c.html(errorPage("Connecting Google Drive expired or was started in another browser. Please try again."), 400);
  }
  if (!backupsAvailable(c.env) || (await account(c.env.DB, userId)).plan !== "pro") return c.redirect("/account", 303);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: c.env.GOOGLE_CLIENT_ID,
      client_secret: c.env.GOOGLE_CLIENT_SECRET,
      code,
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: backupRedirectUri(c.env)
    })
  });
  const token = await res.json<{ refresh_token?: string; scope?: string; id_token?: string }>();
  // Google's consent page lets people untick the Drive permission; without it there's nothing to do.
  if (!token.refresh_token || !(token.scope ?? "").split(" ").includes(DRIVE_SCOPE)) {
    return c.html(errorPage("Context needs permission to add files to your Google Drive. Please try again and leave that box ticked."), 400);
  }
  let email: string | null = null;
  if (token.id_token) {
    try {
      email = (JSON.parse(atob(token.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as GoogleIdToken).email ?? null;
    } catch {
      email = null;
    }
  }
  await saveConnection(c.env, userId, token.refresh_token, email);
  const error = await backupUser(c.env, userId);
  return c.redirect(error ? "/account" : "/account?done=backup-connected", 303);
});

app.post("/backup/now", async (c) => {
  const wait = await manualBackupWait(c.env.DB, c.get("userId"));
  if (wait > 0) {
    return c.html(await renderAccount(c, undefined, { notice: `A backup just ran. You can back up again in ${wait} minute${wait === 1 ? "" : "s"}.` }), 429);
  }
  const error = await backupUser(c.env, c.get("userId"));
  return error ? c.html(await renderAccount(c, undefined, { notice: error }), 400) : c.redirect("/account?done=backup-saved", 303);
});

app.post("/backup/frequency", async (c) => {
  const f = (await c.req.formData()).get("frequency") === "weekly" ? "weekly" : "daily";
  await setFrequency(c.env.DB, c.get("userId"), f);
  return c.redirect("/account?done=backup-frequency", 303);
});

app.post("/backup/disconnect", async (c) => {
  await disconnectBackup(c.env, c.get("userId"));
  return c.redirect("/account?done=backup-disconnected", 303);
});

// --- Pro tools: automatic cleanup ---------------------------------------------------

async function renderCleanup(c: Ctx, notice?: string) {
  const userId = c.get("userId");
  const [a, settings] = await Promise.all([account(c.env.DB, userId), cleanupSettings(c.env.DB, userId)]);
  const pro = a.plan === "pro";
  const items = pro ? await pendingSuggestions(c.env.DB, userId) : [];
  const cooldown = new Date(Date.now() - MANUAL_COOLDOWN_MINUTES * 60_000).toISOString();
  return cleanupPage(items, {
    pro,
    available: cleanupAvailable(c.env),
    billing: billingEnabled(c.env),
    lastRun: settings.lastRun,
    canRunNow: !settings.lastRun || settings.lastRun < cooldown,
    notice
  });
}

// The actions need Pro; the page itself explains Pro to everyone else. ("/cleanup/*" also
// matches "/cleanup", which must stay reachable or this would redirect to itself.)
app.use("/cleanup/*", async (c, next) => {
  if (c.req.path !== "/cleanup" && (await account(c.env.DB, c.get("userId"))).plan !== "pro") return c.redirect("/cleanup", 303);
  await next();
});

app.get("/cleanup", async (c) => c.html(await renderCleanup(c)));

app.post("/cleanup/run", async (c) => {
  const userId = c.get("userId");
  const { lastRun } = await cleanupSettings(c.env.DB, userId);
  const cooldown = new Date(Date.now() - MANUAL_COOLDOWN_MINUTES * 60_000).toISOString();
  if (!cleanupAvailable(c.env) || (lastRun && lastRun >= cooldown)) return c.redirect("/cleanup", 303);
  const found = await cleanupUser(c.env, userId);
  return c.html(await renderCleanup(c, found ? `Found ${found} thing${found === 1 ? "" : "s"} to tidy up.` : "Everything looks tidy."));
});

app.post("/cleanup/apply-all", async (c) => {
  const n = await applyMerges(c.env.DB, c.get("userId"));
  return c.html(await renderCleanup(c, `Combined ${n} repeat${n === 1 ? "" : "s"}. Undo any of them from History.`));
});

app.post("/cleanup/auto", async (c) => {
  await setCleanupAuto(c.env.DB, c.get("userId"), (await c.req.formData()).get("auto") === "1");
  return c.redirect("/account?done=cleanup-saved", 303);
});

app.post("/cleanup/:id/apply", async (c) => {
  const ok = await applySuggestion(c.env.DB, c.get("userId"), c.req.param("id"));
  return c.html(await renderCleanup(c, ok ? "Done. You can undo it from History." : "That suggestion no longer fits your memories, so it was skipped."));
});

app.post("/cleanup/:id/dismiss", async (c) => {
  await dismissSuggestion(c.env.DB, c.get("userId"), c.req.param("id"));
  return c.redirect("/cleanup", 303);
});

// Sends the user to Stripe's hosted checkout. Someone already on Pro goes to the portal
// instead, so nobody ends up paying for two subscriptions.
app.post("/billing/checkout", async (c) => {
  if (!billingEnabled(c.env)) return c.redirect("/account", 303);
  const a = await account(c.env.DB, c.get("userId"));
  if (a.paid_plan === "pro" && a.stripe_customer_id) return c.redirect(await createPortal(c.env, a.stripe_customer_id), 303);
  const form = await c.req.formData();
  const url = await createCheckout(c.env, a, form.get("interval") === "year" ? "year" : "month");
  count(c, recordPro(c.env.DB, a.id, "checkout", form.get("from") === "welcome" ? "welcome" : "account"));
  return c.redirect(url, 303);
});

app.post("/billing/portal", async (c) => {
  const a = await account(c.env.DB, c.get("userId"));
  if (!billingEnabled(c.env) || !a.stripe_customer_id) return c.redirect("/account", 303);
  return c.redirect(await createPortal(c.env, a.stripe_customer_id), 303);
});

app.get("/history", async (c) => {
  const a = await account(c.env.DB, c.get("userId"));
  // A lapsed Pro account can still look at (but not restore) history during its grace period.
  const entries = a.plan === "pro" || a.history > 0 ? await listHistory(c.env.DB, a.id) : [];
  return c.html(historyPage(entries, { plan: a.plan, billing: billingEnabled(c.env), historyUntil: a.history_until }));
});

app.post("/history/:id/restore", async (c) => {
  const userId = c.get("userId");
  const a = await account(c.env.DB, userId);
  if (a.plan !== "pro") return c.redirect("/history", 303);
  const result = await restoreMemory(c.env.DB, userId, c.req.param("id"));
  if (result === "limit") return c.html(errorPage(limitMessage("pro")), 400);
  return c.redirect(result ? "/" : "/history", 303);
});

// Revokes every assistant's access first: if deleting the data then failed, the user could
// retry, but a grant left behind for a deleted user would be an orphaned credential.
app.post("/account/delete", async (c) => {
  const userId = c.get("userId");
  const form = await c.req.formData();
  if (String(form.get("confirm") ?? "").trim().toLowerCase() !== "delete") {
    return c.html(await renderAccount(c, "Type delete to confirm."), 400);
  }
  // Stop billing first: a paid subscription left running for a deleted account would keep charging.
  const a = await account(c.env.DB, userId);
  if (a.stripe_subscription_id && billingEnabled(c.env)) await cancelSubscription(c.env, a.stripe_subscription_id);
  const oauth = c.env.OAUTH_PROVIDER;
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(userId, { cursor });
    for (const grant of page.items) await oauth.revokeGrant(grant.id, userId);
    cursor = page.cursor;
  } while (cursor);
  await disconnectBackup(c.env, userId);
  await deleteUserData(c.env.DB, userId);
  c.header("Set-Cookie", clearSessionCookie);
  return c.html(accountDeletedPage());
});

// Downloads of everything active, so the user can take their memory elsewhere.
app.get("/export/memories.json", async (c) => {
  const userId = c.get("userId");
  const [memories, threads, digests] = await Promise.all([listActive(c.env.DB, userId), exportThreads(c.env.DB, userId), exportDigests(c.env.DB, userId)]);
  const json = exportJson(memories, new Date().toISOString(), threads, digests);
  return c.body(json, 200, download("application/json", "json"));
});

app.get("/export/memories.md", async (c) => {
  const md = exportMarkdown(await listActive(c.env.DB, c.get("userId")), new Date().toISOString());
  return c.body(md, 200, download("text/markdown", "md"));
});

function download(type: string, ext: string): Record<string, string> {
  const date = new Date().toISOString().slice(0, 10);
  return {
    "Content-Type": `${type}; charset=utf-8`,
    "Content-Disposition": `attachment; filename="context-memories-${date}.${ext}"`,
    "Cache-Control": "no-store"
  };
}

const IMPORT_BATCH = 2500;

app.get("/invite", async (c) => {
  const userId = c.get("userId");
  let stats = await referralStats(c.env.DB, userId);
  // Accounts created before referrals, or while the migration was rolling out, get a code here.
  if (!stats.code) {
    await c.env.DB.prepare(`UPDATE users SET referral_code = ? WHERE id = ? AND referral_code IS NULL`)
      .bind(newReferralCode(), userId)
      .run();
    stats = await referralStats(c.env.DB, userId);
  }
  return c.html(invitePage(`${c.env.PUBLIC_URL}/r/${stats.code}`, stats));
});

app.get("/import", (c) => c.html(importPage(IMPORT_PROMPT)));

app.post("/import", async (c) => {
  const form = await c.req.formData();
  const source = String(form.get("source") ?? "import").slice(0, 40);
  const { memories: pasted, skipped } = parseImport(String(form.get("text") ?? ""));
  // At most 2,500 rows per paste bounds one request's work (saved in batches of 500); larger imports go in parts.
  const userId = c.get("userId");
  const [{ left: allowance, plan }, before] = await Promise.all([writeAllowance(c.env.DB, userId), listActive(c.env.DB, userId)]);
  // Pasting an answer again, e.g. because the connection dropped before the page came back, must not save it twice.
  const key = (m: { category: string; content: string }) => `${m.category} ${m.content.trim()}`;
  const memories = onlyNew(pasted, before);
  const take = Math.min(IMPORT_BATCH, allowance);
  const saved = await insertMemories(c.env.DB, userId, memories.slice(0, take), source);
  // Bringing memories into an account that already has some: the page looks for facts that now disagree
  // (POST /import/check), so the person can pick the right one straight away (every plan).
  // If this paste saved nothing new, the page of the paste that did may never have arrived: check that one.
  const lines = new Set(saved.length ? [] : pasted.map(key));
  const at = saved[0]?.created_at ?? before.filter((m) => lines.has(key(m))).map((m) => m.created_at).sort().at(-1);
  const check = cleanupAvailable(c.env) && at && before.some((m) => m.created_at < at) ? at : undefined;
  const overLimit =
    memories.length <= take
      ? undefined
      : allowance <= IMPORT_BATCH
        ? limitMessage(plan)
        : `Up to ${IMPORT_BATCH} memories are imported per paste. Paste the remaining lines again to import them.`;
  return c.html(importResultPage(saved.length, pasted.length - memories.length, skipped, overLimit, check));
});

// The conflict check waits on a model for seconds, so it's a request of its own, sent by the import page once the
// memories are saved. `at` is the created_at that all memories of one import share.
app.post("/import/check", async (c) => {
  const userId = c.get("userId");
  const at = String((await c.req.formData()).get("at") ?? "");
  const work = checkImport(c.env, userId, at);
  // If the person leaves the page, the check still gets up to 30 seconds to save what it finds.
  c.executionCtx.waitUntil(work.catch(() => {}));
  const answered = await work.catch((e) => (console.error("import conflict check failed", e), false));
  if (!answered) return isFragment(c) ? c.body(null, 503) : c.html(errorPage(IMPORT_CHECK_FAILED), 503);
  if (!isFragment(c)) return c.redirect("/conflicts", 303);
  return c.html(importCheckResult(await conflictsFrom(c.env.DB, userId, at)));
});

/** Shares the account's rate limit, as each check makes several model calls. */
async function checkImport(env: Env, userId: string, at: string): Promise<boolean> {
  if (!(await withinLimit(env, userId))) return false;
  const [active, { results: imported }] = await Promise.all([
    listActive(env.DB, userId),
    env.DB.prepare(`SELECT * FROM memories WHERE user_id = ? AND status = 'active' AND created_at = ? ORDER BY rowid`).bind(userId, at).all<Memory>()
  ]);
  return findImportConflicts(env, userId, active.filter((m) => m.created_at < at), imported);
}

/** The pending conflicts that involve memories from this import (older ones wait on /conflicts). */
async function conflictsFrom(db: D1Database, userId: string, at: string) {
  return (await pendingSuggestions(db, userId, "conflicts")).filter((s) => s.memories.some((m) => m.created_at === at));
}

// Facts that disagree after an import. Keeping one forgets the others; "both are right" dismisses it.
app.get("/conflicts", async (c) => c.html(conflictsPage(await pendingSuggestions(c.env.DB, c.get("userId"), "conflicts"))));

app.post("/conflicts/:id/keep", async (c) => {
  const keep = String((await c.req.formData()).get("keep") ?? "");
  const ok = await keepFromConflict(c.env.DB, c.get("userId"), c.req.param("id"), keep);
  if (isFragment(c)) return c.body(null, ok ? 204 : 409);
  return c.redirect("/conflicts", 303);
});

app.post("/conflicts/:id/both", async (c) => {
  await dismissSuggestion(c.env.DB, c.get("userId"), c.req.param("id"));
  if (isFragment(c)) return c.body(null, 204);
  return c.redirect("/conflicts", 303);
});

app.get("/connect", (c) => c.html(connectPage(`${c.env.PUBLIC_URL}/mcp`, appGuide(c.req.query("app"))?.id)));

// The memories page sends these in the background (X-Fragment: 1) and swaps the card in
// place, so the page keeps its scroll position. Plain form posts still get a redirect.
const isFragment = (c: Ctx) => c.req.header("X-Fragment") === "1";

function cardOrRedirect(c: Ctx, memory: Memory | null) {
  if (!isFragment(c)) return c.redirect("/");
  return memory ? c.html(memoryCard(memory)) : c.body(null, 404);
}

// The next part of a long list, linked from the memories page (views.ts: listPart).
app.get("/memories/list", async (c) => {
  const category = c.req.query("category") as Category;
  if (!CATEGORIES.includes(category)) return c.redirect("/");
  const of = { category, guess: c.req.query("guess") === "1", query: (c.req.query("q") ?? "").trim().slice(0, 200) };
  const run = filterMemories(await listActive(c.env.DB, c.get("userId"), category), of.query).filter((m) => !m.explicit === of.guess);
  const part = listPart(run, Number(c.req.query("left")) || 0, NEXT_PART, of);
  c.header("Cache-Control", "no-store"); // the same address gives a page or only the part
  return c.html(isFragment(c) ? part : listPage(part, of));
});

// One card, for a link to a memory (/#m-<id>) that isn't in the part of the list on the page.
app.get("/memories/:id", async (c) => cardOrRedirect(c, await getActive(c.env.DB, c.get("userId"), c.req.param("id"))));

app.get("/memories/:id/edit", async (c) => {
  const memory = await getActive(c.env.DB, c.get("userId"), c.req.param("id"));
  return memory ? c.html(editMemoryPage(memory)) : c.html(notFoundPage(true), 404);
});

// Edits made by the user are, by definition, things the user said.
app.post("/memories/:id/edit", async (c) => {
  const form = await c.req.formData();
  // Forms send each line break as two characters, which the box in the page counts as one.
  const content = String(form.get("content") ?? "").replace(/\r\n/g, "\n").trim();
  const category = String(form.get("category")) as Category;
  if (!content || !CATEGORIES.includes(category)) return isFragment(c) ? c.text("A memory needs some text and a category.", 400) : c.redirect("/");
  if (content.length > MAX_CONTENT) {
    const tooLong = `A memory can have up to ${MAX_CONTENT} characters. This one has ${content.length}.`;
    return isFragment(c) ? c.text(tooLong, 400) : c.html(errorPage(tooLong), 400);
  }
  const updated = await updateMemory(c.env.DB, c.get("userId"), c.req.param("id"), { content, category, explicit: true }, "You");
  return cardOrRedirect(c, updated);
});

app.post("/memories/:id/confirm", async (c) => {
  const userId = c.get("userId");
  const id = c.req.param("id");
  const confirmed = await confirmMemory(c.env.DB, userId, id);
  return cardOrRedirect(c, confirmed ? await getActive(c.env.DB, userId, id) : null);
});

app.get("/work", async (c) => {
  const userId = c.get("userId");
  const plan = await getPlan(c.env.DB, userId);
  const query = (c.req.query("q") ?? "").trim().slice(0, 200);
  if (query) {
    // On Pro each search embeds the query (Workers AI), so it shares the per-account limit with /mcp.
    if (plan === "pro" && !(await withinLimit(c.env, userId))) return c.html(threadsPage({ threads: [], plan, query, limited: true }), 429);
    return c.html(threadsPage({ threads: [], plan, query, hits: await searchThreads(c.env, userId, plan, query, 30) }));
  }
  const week = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("week") ?? "") ? c.req.query("week") : undefined;
  const [threads, digest, weeks] = await Promise.all([
    listThreads(c.env.DB, userId, "all", 200),
    plan === "pro" ? getDigest(c.env.DB, userId, week) : null,
    plan === "pro" ? digestWeeks(c.env.DB, userId) : []
  ]);
  return c.html(threadsPage({ threads, plan, digest, weeks }));
});

app.get("/work/:id", async (c) => {
  const userId = c.get("userId");
  const thread = await getThread(c.env.DB, userId, c.req.param("id"));
  if (!thread) return c.html(notFoundPage(true), 404);
  const [checkpoints, plan] = await Promise.all([getCheckpoints(c.env.DB, userId, thread.id, 500), getPlan(c.env.DB, userId)]);
  if (thread.carried && thread.carried_until) {
    // On Free the folded checkpoints are gone and live on only here. On Pro they're still listed,
    // and merging drops what the carried record repeats.
    checkpoints.push(carriedCheckpoint(thread.id, thread.carried, thread.carried_until));
  }
  return c.html(threadPage(thread, checkpoints, plan, await projectFacts(c.env.DB, userId, thread.id), c.req.query("feedback") === "1"));
});

app.post("/work/:id/feedback", async (c) => {
  const userId = c.get("userId");
  const thread = await getThread(c.env.DB,userId,c.req.param("id"));
  if (!thread) return c.html(notFoundPage(true),404);
  const answer = String((await c.req.formData()).get("answer"));
  if (!["nothing","goal","decision","next step","other"].includes(answer)) return c.text("Invalid answer",400);
  await c.env.DB.prepare(`INSERT INTO handoff_feedback SELECT ?1,date('now'),?2
    WHERE EXISTS (SELECT 1 FROM handoff_days WHERE user_id=?1 AND day=date('now') AND action IN ('same','cross'))
    ON CONFLICT(user_id,day) DO UPDATE SET answer=excluded.answer`).bind(userId,answer).run();
  return c.redirect(`/work/${thread.id}`,303);
});

app.post("/work/:id/pins", async (c) => {
  const userId = c.get("userId");
  const thread = await getThread(c.env.DB, userId, c.req.param("id"));
  if (!thread) return c.html(notFoundPage(true), 404);
  const data = await c.req.formData();
  const field = (name: string) => String(data.get(name) ?? "").trim();
  const label = field("label");
  const value = field("value");
  const proposal = field("proposal");
  const action = field("action");
  if (!label || label.length > 60 || value.length > 400) return c.text("Invalid project fact", 400);
  const db = c.env.DB;
  if (action === "pin" && value) {
    // A manual pin only inserts. Concurrent submissions cannot replace an existing pin.
    const result = await pinStatement(db, thread.id, { label, value }, "free").run();
    if (!result.meta.changes) return c.text("This label already exists or the project has reached its limit of 20 pins.", 409);
  } else if (action === "remove") {
    const result = await db.prepare("DELETE FROM project_facts WHERE thread_id=? AND label=? AND value=? AND coalesce(proposed,'')=?")
      .bind(thread.id, label, value, proposal).run();
    if (!result.meta.changes) return c.text("This pin has changed. Reload the project to review it.", 409);
  } else if ((action === "accept" || action === "keep") && proposal && await getPlan(db,userId) === "pro") {
    const result = await db.prepare("UPDATE project_facts SET value=CASE WHEN ?='accept' THEN proposed ELSE value END, proposed=NULL WHERE thread_id=? AND label=? AND value=? AND proposed=?")
      .bind(action, thread.id, label, value, proposal).run();
    if (!result.meta.changes) return c.text("This proposal has changed. Reload the project to review it.", 409);
  } else return c.text("Invalid review action", 400);
  return c.redirect(`/work/${thread.id}#project-facts`, 303);
});

app.post("/work/:id/status", async (c) => {
  const status = String((await c.req.formData()).get("status"));
  if (status === "active" || status === "done") await setThreadStatus(c.env.DB, c.get("userId"), c.req.param("id"), status);
  return c.redirect(`/work/${c.req.param("id")}`, 303);
});

app.post("/work/:id/delete", async (c) => {
  await deleteThread(c.env.DB, c.get("userId"), c.req.param("id"));
  return c.redirect("/work", 303);
});

app.post("/memories/:id/forget", async (c) => {
  const forgotten = await forgetMemory(c.env.DB, c.get("userId"), c.req.param("id"));
  if (!isFragment(c)) return c.redirect("/");
  return forgotten ? c.body(null, 204) : c.body(null, 404);
});

app.notFound(async (c) => c.html(notFoundPage(!!(await sessionUser(c))), 404));

export default app;
