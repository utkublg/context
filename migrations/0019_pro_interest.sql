-- Interest in Pro for /stats (src/pro-interest.ts): who was shown the plans, which "Pro" links were
-- clicked, and who went on to Stripe's checkout. One row per account, event and place, so it holds
-- no history of visits. user_id is '' for clicks by signed-out visitors, which are only counted.
-- Deliberately not a foreign key, like user_apps.
CREATE TABLE pro_events (
  user_id  TEXT NOT NULL,
  event    TEXT NOT NULL,                 -- 'offer', 'free', 'link', 'account', 'checkout'
  place    TEXT NOT NULL,                 -- where it happened: 'landing', 'welcome', 'history', ...
  times    INTEGER NOT NULL DEFAULT 1,
  first_at TEXT NOT NULL,
  last_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, event, place)
) WITHOUT ROWID;
