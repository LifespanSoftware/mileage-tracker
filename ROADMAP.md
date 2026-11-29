# Roadmap

Ideas for where the project could go next. Nothing here is committed or
scheduled — it's a backlog of suggestions, some gathered by scanning the
current codebase for gaps, others requested by people using the app. Open
an issue if you'd like to pick one up or propose something new.

## Requested by users

This section tracks feature requests that came from people using the app,
as opposed to the rest of this file, which is ideas gathered by scanning
the codebase. There's nothing here yet — this is a new public project and
no one has filed a feature request issue so far.

**Have an idea?** [Open a feature request](https://github.com/christopherdally/mileage-tracker/issues/new?template=feature_request.md)
describing what you're trying to do and what's in the way. Requests that
get traction (reactions, duplicates, follow-up comments) get listed here
with a link back to the issue, so this section becomes a running record of
what people have actually asked for — not just what seemed like a good
idea while reading the code.

## Admin standard

To match the other apps' admin areas. What good looks like, and which app to copy from: [ADMIN_STANDARD.md](https://github.com/LifespanSoftware/knowledge-bank/blob/main/ADMIN_STANDARD.md).

- **Error log screen with Resolve (core).** Errors are only visible through
  the Claude connector today. Show them in Administration, grouped with a
  count, first and last seen and the stack, with Resolve (the server side
  already reopens a resolved error that comes back). Copy the screen from
  GameHubbie (`src/components/AdminErrorLog.tsx`).
- **Status page with "Needs attention" (core).** An admin page that starts
  with what needs attention (new errors, failed backups, low disk), then
  version, uptime, disk and database. Copy from the Knowledge Bank or
  LoopyKin.
- **Keys set on the admin page and stored encrypted (core).** SMTP and S3
  credentials are environment variables today. Set them in Administration,
  stored encrypted (AES-256-GCM) and never shown again. Copy from the
  Knowledge Bank (`src/settings.ts`) or LoopyKin
  (`server/utils/secret-box.ts`).
- **SMB share as a backup destination (core).** Backups go to a local
  folder and S3. Add an SMB share, with a Test button for each destination.
  Copy from the Knowledge Bank or Marquee (`src/backup.js`).
- **Scheduled jobs list with "Run now" (core).** List every background job
  (the daily backup today) with last run, next run and result, and a Run now
  button, plus a `scheduled_jobs` connector tool. Copy from the CMS
  (`src/pages/AdminScheduledJobs.tsx`) or DueBright.
- **In-app changelog (core).** The version is shown, the changelog isn't.
  Show `CHANGELOG.md` in the app, read from the same source as the version.
  Copy from LoopyKin or the CMS (`src/pages/VersionHistory.tsx`).
- **Daily "Try it" checklist with Pass/Fail (core).** Each day in
  `CHANGELOG.md` ends with `### Try it` lines; the app shows them with
  Pass/Fail, and the connector's `checklist` and `save_check` read and test
  them. Copy from the Knowledge Bank (`src/checklist.ts`) or Marquee
  (`src/checks.js`).
- **Knowledge Bank hub (core).** Send feedback and lasting facts to the
  Knowledge Bank (`KNOWLEDGE_BANK_URL`, `KNOWLEDGE_BANK_KEY`), and send any
  AI calls through the hub if AI is added. Copy from Marquee
  (`src/knowledgebank.js`) or LoopyKin (`server/utils/knowledge-bank.ts`).
- **Session list and "sign out other devices" (standard).** Changing a
  password already signs out other devices; add a list of signed-in devices
  and a button to sign out the others. Copy from DueBright
  (`src/pages/AdminSecurity.tsx`).
- **Admin alerts (standard).** A bell in Administration, plus email or
  push, for new errors, failed backups and a full disk. The push part
  overlaps "Push notifications" under Nice to have. Copy from the Knowledge
  Bank (`src/notify.ts`).
- **Site settings page (standard).** One admin page for the app's own
  settings. Copy from DueBright
  (`src/components/admin/SiteSettingsPanels.tsx`).
- **Email settings with a test email (standard).** SMTP set in
  Administration instead of environment variables, with a Send test email
  button. Copy from the CMS (`src/pages/AdminMailSettings.tsx`).
- **Invite by email (optional).** Send an invite link instead of setting a
  password for a new user. Copy from Scanfly.
- **Feature flags (optional).** Switch features on or off without a
  release. Copy from DueBright.
- **Maintenance mode (optional).** Admins still get in; everyone else sees
  a message. Copy from DueBright.

## Accounts & security

- **Password reset for plain-username accounts.** "Forgot your password?"
  emails the username, so it only works when the username is an email
  address. A separate, optional email address per user would cover the
  rest; today an admin resets those passwords.
- **Passkeys.** Two-step sign-in uses authenticator-app codes. Passkeys
  (WebAuthn) would be phishing-resistant and quicker on a phone.

## Money & locale

- **Multi-currency / non-GBP support.** Amounts, rates and formatting are
  hardcoded to GBP and `en-GB` (`client/src/util.js`, `client/src/pdf.js`:
  `£`, "pence per mile"). Supporting other currencies would need a
  per-user or per-org currency setting threaded through calc, PDF and UI.
- **Localization (i18n).** All UI strings and the generated PDF are English
  only; there's no translation layer.

## Reporting & export

- **Per-employer/cost-centre tagging.** Useful for anyone claiming mileage
  from more than one organisation in the same period.
- **Year-end / tax-year summary report**, distinct from the rolling claim
  periods, for self-assessment or annual expense reporting.

## Quality & operations

- **Linting.** No ESLint/Prettier configuration is present, so style and
  common bug patterns aren't checked automatically. It could run alongside
  the tests in `.github/workflows/ci.yml`.
- **Server-side test coverage for auth edge cases.** `server/test/` covers
  the happy paths (login, sync, fuel, receipts, vehicles) well; token expiry, replay,
  and the admin-deactivation-signs-out-other-devices path don't have
  dedicated tests yet.
- **Health/readiness metrics.** `/api/health` reports whether the database
  is reachable; there's no structured metrics or logging output for
  monitoring a production deployment (request latency, backup success/
  failure, sync volume).

## Nice to have

- **Push notifications** for backup failures or a nearing claim-period
  deadline, now that the app is already a PWA. Backup-failure alerts are
  part of "Admin alerts" under Admin standard.
- **Shared/team rate presets**, so an admin can publish a rate that new
  users inherit by default instead of each person entering their own.
- **Journey import from a calendar.** Journeys can be imported from a CSV
  file; reading them from calendar entries would save retyping for people
  who plan visits there.

---

Have a suggestion not listed here? [Open a feature request](https://github.com/christopherdally/mileage-tracker/issues/new?template=feature_request.md) —
see [Contributing](README.md#contributing) in the README.
