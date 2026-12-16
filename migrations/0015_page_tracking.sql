-- Page attribution for /stats (src/pages.ts): views of public pages by signed-out visitors,
-- and which page led to each sign-up. Counts only: no visitor ids or IP addresses.

-- One row per public page per UTC day.
CREATE TABLE page_views (
  day   TEXT NOT NULL,                    -- 'YYYY-MM-DD', UTC
  path  TEXT NOT NULL,                    -- e.g. '/guides/what-does-chatgpt-know-about-me'
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path)
) WITHOUT ROWID;

-- The first public page the user saw before signing up, and the page they clicked sign-in on.
-- Either can be a label instead: '(sign-in from an AI app)' when an AI app's connect flow sent
-- them to sign in, '(no page: straight to sign-in)' when sign-in had no page before it.
-- Null for accounts from before tracking started.
ALTER TABLE users ADD COLUMN landing_page TEXT;
ALTER TABLE users ADD COLUMN signup_page TEXT;
