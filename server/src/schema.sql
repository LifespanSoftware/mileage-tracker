-- Mileage Tracker schema. Safe to run repeatedly.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- One shared counter for every synced row change; devices pull "everything after N".
CREATE SEQUENCE IF NOT EXISTS sync_seq;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  is_admin      BOOLEAN NOT NULL DEFAULT FALSE,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  vehicle       TEXT NOT NULL DEFAULT '',   -- e.g. "Ford Focus AB12 CDE"
  token_version INTEGER NOT NULL DEFAULT 0, -- bump to invalidate all sessions
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS report_settings (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  days JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL
);

-- Per-user pence-per-mile rate periods. end_date NULL = still current.
-- Added after the first release; safe on existing databases.
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS rate_periods (
  id             UUID PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label          TEXT NOT NULL DEFAULT '',
  pence_per_mile NUMERIC(8,2) NOT NULL CHECK (pence_per_mile >= 0),
  start_date     DATE NOT NULL,
  end_date       DATE,
  deleted        BOOLEAN NOT NULL DEFAULT FALSE,
  client_updated_at TIMESTAMPTZ NOT NULL,      -- last edit time on the device (conflict resolution)
  server_seq     BIGINT NOT NULL DEFAULT nextval('sync_seq'), -- drives incremental pulls
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS rate_periods_user_seq ON rate_periods(user_id, server_seq);

-- Daily mileage entries.
CREATE TABLE IF NOT EXISTS trips (
  id            UUID PRIMARY KEY,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trip_date     DATE NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  start_odometer NUMERIC(10,1),
  end_odometer   NUMERIC(10,1),
  miles         NUMERIC(10,1) NOT NULL CHECK (miles >= 0),
  rate_override_pence NUMERIC(8,2),   -- optional custom rate for just this entry
  deleted       BOOLEAN NOT NULL DEFAULT FALSE,
  client_updated_at TIMESTAMPTZ NOT NULL,
  server_seq    BIGINT NOT NULL DEFAULT nextval('sync_seq')
);
CREATE INDEX IF NOT EXISTS trips_user_seq ON trips(user_id, server_seq);
CREATE INDEX IF NOT EXISTS trips_user_date ON trips(user_id, trip_date);

-- Fuel bought for the vehicle, so the money paid out can be compared with the mileage claimed.
CREATE TABLE IF NOT EXISTS fuel_purchases (
  id            UUID PRIMARY KEY,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purchase_date DATE NOT NULL,
  amount_pence  INTEGER NOT NULL CHECK (amount_pence >= 0),
  litres        NUMERIC(8,2),
  odometer      NUMERIC(10,1),
  description   TEXT NOT NULL DEFAULT '',            -- e.g. "Tesco Extra, Cardiff"
  receipt_ids   JSONB NOT NULL DEFAULT '[]'::jsonb,  -- ids of rows in receipt_files
  deleted       BOOLEAN NOT NULL DEFAULT FALSE,
  client_updated_at TIMESTAMPTZ NOT NULL,
  server_seq    BIGINT NOT NULL DEFAULT nextval('sync_seq')
);
CREATE INDEX IF NOT EXISTS fuel_user_seq ON fuel_purchases(user_id, server_seq);

-- Receipt photos and PDFs. Kept in the database so they're included in every backup.
CREATE TABLE IF NOT EXISTS receipt_files (
  id          UUID PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mime        TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL,
  data        BYTEA NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS backups (
  id          SERIAL PRIMARY KEY,
  filename    TEXT NOT NULL,
  target      TEXT NOT NULL,          -- 'local' or 's3'
  location    TEXT NOT NULL,          -- path or s3://bucket/key
  size_bytes  BIGINT,
  status      TEXT NOT NULL,          -- 'ok' | 'failed'
  error       TEXT,
  created_by  TEXT,                   -- username or 'schedule'
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Server-wide settings. 'data_epoch' changes after a restore so devices know to re-download everything.
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO meta (key, value) VALUES ('data_epoch', gen_random_uuid()::text) ON CONFLICT (key) DO NOTHING;



CREATE TABLE IF NOT EXISTS report_archives (
 id UUID PRIMARY KEY,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 report_month TEXT NOT NULL,
 filename TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE,
 size_bytes INTEGER NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS report_archives_user ON report_archives(user_id, report_month);

-- Vehicles. A user can drive more than one; journeys and fuel each point at the vehicle used.
CREATE TABLE IF NOT EXISTS vehicles (
  id            UUID PRIMARY KEY,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,              -- e.g. "Ford Focus AB12 CDE"
  deleted       BOOLEAN NOT NULL DEFAULT FALSE,
  client_updated_at TIMESTAMPTZ NOT NULL,
  server_seq    BIGINT NOT NULL DEFAULT nextval('sync_seq')
);
CREATE INDEX IF NOT EXISTS vehicles_user_seq ON vehicles(user_id, server_seq);
-- No foreign key: the ids are chosen on the device and a deleted vehicle stays as a tombstone.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS vehicle_id UUID;
ALTER TABLE fuel_purchases ADD COLUMN IF NOT EXISTS vehicle_id UUID;

-- Before vehicles had their own table each user had one free-text vehicle. Turn it into their
-- first vehicle and attach their existing entries to it. Runs once per user: afterwards they have a row.
WITH made AS (
  INSERT INTO vehicles (id, user_id, name, client_updated_at)
  SELECT gen_random_uuid(), u.id, btrim(u.vehicle), now() FROM users u
  WHERE btrim(u.vehicle) <> '' AND NOT EXISTS (SELECT 1 FROM vehicles v WHERE v.user_id = u.id)
  RETURNING id, user_id
), moved AS (
  UPDATE trips t SET vehicle_id = made.id, server_seq = nextval('sync_seq')
  FROM made WHERE t.user_id = made.user_id AND t.vehicle_id IS NULL
)
UPDATE fuel_purchases f SET vehicle_id = made.id, server_seq = nextval('sync_seq')
FROM made WHERE f.user_id = made.user_id AND f.vehicle_id IS NULL;

-- Two-step sign-in (TOTP authenticator app). The secret is set when setup starts and only counts once enabled.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT NOT NULL DEFAULT 0;         -- a code can't be used twice
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_codes JSONB NOT NULL DEFAULT '[]'::jsonb; -- SHA-256 hashes, each usable once

-- Passkeys (WebAuthn), as an alternative to the authenticator code at sign-in. public_key is SPKI DER.
CREATE TABLE IF NOT EXISTS passkeys (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key    BYTEA NOT NULL,
  counter       BIGINT NOT NULL DEFAULT 0,
  name          TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(user_id);
-- One-time challenges for registering and signing in with a passkey. Each is used once.
CREATE TABLE IF NOT EXISTS passkey_challenges (
  challenge   TEXT PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL
);

-- Emailed password reset links. Only a hash of the token is stored.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash  TEXT PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- What admins did and security changes to accounts, for review later. Names are copied in so
-- entries still read properly after a user is deleted.
CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor       TEXT NOT NULL DEFAULT '',   -- username, or '' when nobody was signed in
  action      TEXT NOT NULL,              -- e.g. 'user.create'
  target      TEXT NOT NULL DEFAULT '',   -- username or backup filename the action was about
  detail      JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip          TEXT NOT NULL DEFAULT ''
);

-- Attempt counters for rate limiting. In the database so they survive restarts and are shared by replicas.
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL,
  count        INTEGER NOT NULL
);

-- Errors the app ran into, for an admin (or Claude, through the connector) to look at.
-- One row per distinct problem; repeats bump the count.
CREATE TABLE IF NOT EXISTS error_log (
  id          BIGSERIAL PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  source      TEXT NOT NULL,              -- 'server' | 'app' (a person's phone or browser) | 'job' (backups, email, tidy-up)
  message     TEXT NOT NULL,
  stack       TEXT NOT NULL DEFAULT '',
  context     JSONB NOT NULL DEFAULT '{}'::jsonb,   -- from the latest occurrence
  count       INTEGER NOT NULL DEFAULT 1,
  first_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

-- Claude connector: sign-in by web page (OAuth 2.1 with PKCE). Only hashes of codes and tokens are stored.
CREATE TABLE IF NOT EXISTS oauth_clients (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT '',
  redirect_uris JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash      TEXT PRIMARY KEY,
  client_id      TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri   TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at     TIMESTAMPTZ NOT NULL
);
-- One row per connection an admin has approved; refreshing replaces the tokens in place.
CREATE TABLE IF NOT EXISTS oauth_tokens (
  id              BIGSERIAL PRIMARY KEY,
  client_id       TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_hash     TEXT NOT NULL UNIQUE,
  access_expires  TIMESTAMPTZ NOT NULL,
  refresh_hash    TEXT NOT NULL UNIQUE,
  refresh_expires TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at    TIMESTAMPTZ
);

-- Changes Claude asked for through the connector. Nothing happens until an admin approves one in the app.
CREATE TABLE IF NOT EXISTS change_requests (
  id           BIGSERIAL PRIMARY KEY,
  kind         TEXT NOT NULL,
  params       JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary      TEXT NOT NULL,             -- what will happen, written by the server from kind and params
  reason       TEXT NOT NULL DEFAULT '',  -- why, in Claude's words
  status       TEXT NOT NULL DEFAULT 'pending',  -- pending | applied | failed | rejected
  result       TEXT NOT NULL DEFAULT '',
  requested_by TEXT NOT NULL DEFAULT '',  -- the connection it came through
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by   TEXT NOT NULL DEFAULT '',
  decided_at   TIMESTAMPTZ
);

-- Improvements and feedback Claude left through the connector, to be copied into ROADMAP.md in the repository.
CREATE TABLE IF NOT EXISTS suggestions (
  id           BIGSERIAL PRIMARY KEY,
  kind         TEXT NOT NULL DEFAULT 'improvement',  -- improvement | feedback | bug
  title        TEXT NOT NULL,
  detail       TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'new',          -- new | added (now in ROADMAP.md) | dismissed
  suggested_by TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Background jobs (Settings, Scheduled jobs): one row per run, newest 50 kept for each job.
CREATE TABLE IF NOT EXISTS job_runs (
  id          BIGSERIAL PRIMARY KEY,
  job         TEXT NOT NULL,
  trigger     TEXT NOT NULL,                     -- 'schedule', 'start', or the admin who pressed Run now
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status      TEXT NOT NULL DEFAULT 'running',   -- running | ok | failed
  result      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS job_runs_by_job ON job_runs (job, id DESC);

-- The automatic checks of the app's features (feature-checks.js), each with its last result.
CREATE TABLE IF NOT EXISTS feature_checks (
  id      TEXT PRIMARY KEY,
  ok      BOOLEAN NOT NULL,
  message TEXT NOT NULL DEFAULT '',          -- what went wrong; no personal details
  at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- No longer used: what people marked on the release checklist before the automatic checks took its place (1.2.19).
-- The release checklist: each "### Try it" line in CHANGELOG.md, marked Pass or Fail by a person
-- in the app, and separately by Claude through the connector. Lines are matched by a hash of their text.
CREATE TABLE IF NOT EXISTS checklist_marks (
  version   TEXT NOT NULL,
  line_key  TEXT NOT NULL,
  checker   TEXT NOT NULL,                       -- 'person' | 'claude'
  line      TEXT NOT NULL,
  result    TEXT NOT NULL,                       -- pass | fail
  note      TEXT NOT NULL DEFAULT '',
  marked_by TEXT NOT NULL DEFAULT '',
  marked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (version, line_key, checker)
);

-- Site settings saved in the app (Settings, Site settings). They win over environment variables of the
-- same name. Secrets are encrypted (see settings.js).
CREATE TABLE IF NOT EXISTS site_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  secret     BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Signed-in devices. A sign-in token names its session; signing a device out revokes the row.
-- Sessions from before a password change (an older token_version) no longer count.
CREATE TABLE IF NOT EXISTS sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL,
  token_version INTEGER NOT NULL,
  device        TEXT NOT NULL DEFAULT '',
  ip            TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions (user_id);

-- Invite by email: the account exists from the start, but nobody can sign in to it until the person
-- follows the emailed link and chooses a password. invited_at is cleared when they do.
ALTER TABLE users ADD COLUMN IF NOT EXISTS invited_at TIMESTAMPTZ;
ALTER TABLE password_resets ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'reset';  -- reset | invite

-- Admin alerts (the bell on Settings, and email to the addresses on Site settings). The same alert
-- isn't raised again while one is unread and less than a day old; repeats are counted instead.
CREATE TABLE IF NOT EXISTS alerts (
  id         BIGSERIAL PRIMARY KEY,
  key        TEXT NOT NULL,                 -- what it is about, e.g. 'error:12', 'disk'
  level      TEXT NOT NULL,                 -- error | warn | info
  title      TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  page       TEXT NOT NULL DEFAULT 'status',
  repeats    INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at    TIMESTAMPTZ,
  emailed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS alerts_by_key ON alerts (key, id DESC);

-- Optional email address for password reset, for accounts whose username isn't one.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;

-- Help, support and legal for users (1.2.12).
-- Contact messages, problem reports and ideas. An idea's me_too counts the people who agreed with it.
CREATE TABLE IF NOT EXISTS support_messages (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       TEXT NOT NULL CHECK (kind IN ('contact','problem','idea')),
  user_id    UUID REFERENCES users(id) ON DELETE SET NULL,   -- kept (without the link) if the person deletes their account
  name       TEXT NOT NULL DEFAULT '',
  email      TEXT NOT NULL DEFAULT '',
  text       TEXT NOT NULL,
  page       TEXT NOT NULL DEFAULT '',
  version    TEXT NOT NULL DEFAULT '',
  error_id   BIGINT,
  status     TEXT NOT NULL DEFAULT 'new',                    -- new | waiting | answered | closed
  me_too     INTEGER NOT NULL DEFAULT 0,
  reply      TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The picture someone chose to send with a problem report. Goes when their account does.
CREATE TABLE IF NOT EXISTS support_screenshots (
  message_id UUID PRIMARY KEY REFERENCES support_messages(id) ON DELETE CASCADE,
  mime       TEXT NOT NULL,
  data       BYTEA NOT NULL
);
CREATE INDEX IF NOT EXISTS support_messages_kind ON support_messages(kind, status, created_at);
CREATE TABLE IF NOT EXISTS support_me_too (
  message_id UUID NOT NULL REFERENCES support_messages(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, user_id)
);

-- A banner an admin writes (planned maintenance, a new feature), shown to everyone until it ends.
CREATE TABLE IF NOT EXISTS announcements (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  text       TEXT NOT NULL,
  level      TEXT NOT NULL DEFAULT 'info',                   -- info | warn | important
  until_at   TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- When it starts showing (NULL: at once). The Network Manager sets it.
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ;

-- The privacy policy, terms and cookies copy published in the Network Manager (PUT /api/hub/legal): the app keeps its own copy.
CREATE TABLE IF NOT EXISTS legal_documents (
  kind        TEXT NOT NULL CHECK (kind IN ('privacy','terms','cookies')),
  version     TEXT NOT NULL,
  effective   DATE NOT NULL,
  important   BOOLEAN NOT NULL DEFAULT FALSE,
  html        TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, version)
);

-- Public sign-up (1.2.13). Accounts made by an admin or an invite are confirmed already (the default).
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_confirmed BOOLEAN NOT NULL DEFAULT TRUE;   -- false until the link in the sign-up email is used
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_approval BOOLEAN NOT NULL DEFAULT FALSE; -- signed up in "open with approval" mode, not yet approved
ALTER TABLE users ADD COLUMN IF NOT EXISTS self_signup BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS welcomed_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_prefs JSONB NOT NULL DEFAULT '{}'::jsonb;   -- { reminder: true } for the monthly claim reminder
ALTER TABLE users ADD COLUMN IF NOT EXISTS reminded_month TEXT;                               -- 'YYYY-MM' of the last reminder sent

-- No longer used (1.2.19). Claude's automatic checks for release checklist lines (the connector's save_check with steps, run again by run_checks).
CREATE TABLE IF NOT EXISTS checklist_checks (
  version   TEXT NOT NULL,
  line_key  TEXT NOT NULL,
  covers    TEXT NOT NULL,                       -- all | part
  by_hand   TEXT NOT NULL DEFAULT '',            -- with 'part': what a person still has to try
  steps     JSONB NOT NULL,
  saved_by  TEXT NOT NULL DEFAULT '',
  saved_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (version, line_key)
);

-- The Network Manager (HUB_INTEGRATION.md): events waiting to go to api.tavvi.app, kept 30 days after they are sent for
-- GET /api/hub/changes. An event is only queued while the app has an app key.
CREATE TABLE IF NOT EXISTS hub_outbox (
  seq         BIGSERIAL PRIMARY KEY,
  id          UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  type        TEXT NOT NULL,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts    INTEGER NOT NULL DEFAULT 0,
  next_try_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error  TEXT NOT NULL DEFAULT '',
  sent_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS hub_outbox_waiting ON hub_outbox (next_try_at) WHERE sent_at IS NULL;
ALTER TABLE suggestions ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'normal';     -- low | normal | high
ALTER TABLE support_messages ADD COLUMN IF NOT EXISTS thread JSONB NOT NULL DEFAULT '[]'::jsonb;  -- replies: [{ from: 'team', text, at, by }]

-- Statistics for the Network Manager are totals only. Who was active on a day is kept 40 days, to count each person once.
CREATE TABLE IF NOT EXISTS active_days (
  day     DATE NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (day, user_id)
);
CREATE TABLE IF NOT EXISTS usage_counts (
  day   DATE NOT NULL,
  name  TEXT NOT NULL,           -- signins, journeys_added, fuel_added, claims_archived, visit:… and speed:… (visitors.js)
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name)
);

-- Sign in with Tavvi.app. tavvi_blocked marks a block that came from Tavvi.app, so only that one is lifted from there.
ALTER TABLE users ADD COLUMN IF NOT EXISTS tavvi_sub TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tavvi_profile_version BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tavvi_blocked BOOLEAN NOT NULL DEFAULT FALSE;
-- With Tavvi.app only: until when this administrator's password works at /#local (create-admin opens it for 24 hours).
ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_until TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS users_tavvi_sub ON users (tavvi_sub) WHERE tavvi_sub IS NOT NULL;
CREATE TABLE IF NOT EXISTS tavvi_seen_tokens (
  jti        TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL
);
-- One-time codes that hand a finished Tavvi.app sign-in to the app (or to the Claude connector's sign-in page).
CREATE TABLE IF NOT EXISTS tavvi_handoffs (
  code_hash  TEXT PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL,        -- app | connector
  expires_at TIMESTAMPTZ NOT NULL
);

-- Replaced by the Tavvi.app app key (1.2.14).
DELETE FROM site_settings WHERE key IN ('KNOWLEDGE_BANK_URL', 'KNOWLEDGE_BANK_KEY', 'HUB_API_KEY');

-- Who has which paid plan, as the Network Manager last said (plans.js; the plans themselves are in meta, 'plans'). Kept by
-- Tavvi.app id, because it can come before their first visit. Times stay as text, as sent, so an older message is told apart.
CREATE TABLE IF NOT EXISTS plan_people (
  tavvi_sub TEXT PRIMARY KEY,
  plan      TEXT,
  until_at  TEXT,
  sent_at   TEXT NOT NULL
);
