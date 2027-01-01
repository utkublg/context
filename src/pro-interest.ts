// Who is interested in Pro, for the private /stats page: who was shown the plans, which Pro links
// people click, and who goes on to Stripe's checkout (src/stripe.ts records who pays).
import { NOW_SQL, PLAN_SQL } from "./memories";

/** Every place with a link to Pro. They all go through /pro?from=<place>, which counts the click. */
export const PRO_PLACES = ["landing", "search", "work", "project-facts", "work-summary", "work-timeline", "history", "cleanup"] as const;
export type ProPlace = (typeof PRO_PLACES)[number];

export const proLink = (place: ProPlace) => `/pro?from=${place}`;
export const proPlace = (value: string | undefined): ProPlace | null => PRO_PLACES.find((p) => p === value) ?? null;

/** offer: saw the plans page. free: chose Free there. link: clicked a Pro link. account: saw the
 *  Account page with its upgrade buttons. checkout: was sent to Stripe. */
type ProEvent = "offer" | "free" | "link" | "account" | "checkout";

/** `userId` is null for a signed-out visitor, who is counted without anything that identifies them. */
export async function recordPro(db: D1Database, userId: string | null, event: ProEvent, place: ProPlace | "welcome" | "account"): Promise<void> {
  await db
    .prepare(
      `INSERT INTO pro_events (user_id, event, place, first_at, last_at) VALUES (?, ?, ?, ${NOW_SQL}, ${NOW_SQL})
       ON CONFLICT (user_id, event, place) DO UPDATE SET times = times + 1, last_at = excluded.last_at`
    )
    .bind(userId ?? "", event, place)
    .run();
}

/** Whether to show the plans page: once per account, and never to someone who has Pro. */
export async function needsOffer(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT ${PLAN_SQL} = 'free' AND NOT EXISTS (SELECT 1 FROM pro_events WHERE user_id = ?1 AND event = 'offer') AS needed
       FROM users WHERE id = ?1`
    )
    .bind(userId)
    .first<{ needed: number }>();
  return !!row?.needed;
}

export interface ProStats {
  /** Accounts that did each thing at least once. */
  users: Record<ProEvent, number>;
  /** Per place: accounts that clicked, and clicks by signed-out visitors. */
  links: { place: string; users: number; signedOut: number }[];
  /** Accounts sent to checkout, by the page they came from. */
  checkouts: { place: string; users: number }[];
}

export async function proStats(db: D1Database): Promise<ProStats> {
  const [events, places] = await db.batch<{ event: ProEvent; place: string; users: number; signedOut: number }>([
    db.prepare(`SELECT event, COUNT(DISTINCT user_id) AS users FROM pro_events WHERE user_id != '' GROUP BY event`),
    db.prepare(
      `SELECT event, place, SUM(user_id != '') AS users, SUM(CASE WHEN user_id = '' THEN times ELSE 0 END) AS signedOut
       FROM pro_events WHERE event IN ('link', 'checkout') GROUP BY event, place ORDER BY users DESC, signedOut DESC, place`
    )
  ]);
  const users = { offer: 0, free: 0, link: 0, account: 0, checkout: 0 };
  for (const e of events.results) users[e.event] = e.users;
  return {
    users,
    links: places.results.filter((p) => p.event === "link"),
    checkouts: places.results.filter((p) => p.event === "checkout")
  };
}
