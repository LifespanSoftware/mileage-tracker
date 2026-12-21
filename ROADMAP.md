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

Still to do from the "Help, support and legal" table:

- **Sign in with Tavvi.app Account**: OpenID Connect with PKCE, linking by verified email, the Local / Both / Tavvi.app-only setting, back-channel logout. Not started.
- **Report a problem**: the optional screenshot, and sending it through the hub outbox (`problem.reported`); today it is stored and emailed to the alert address.
- **Contact form, Suggest an idea, Announcements**: `message.new`, `idea.suggested` events and a shared announcement from the Network Manager need the hub API and outbox, which this app doesn't have yet.
- **Delete my account**: `access.removed` for a Tavvi.app account comes with the sign-in above.
- **Status page**: shown on tavvi.app/status once the bank's 5-minute check can read `/api/public/status`; email isn't checked.

Still to do from the "Public sign-up and the public site" table (1.2.13 built each item; these are the parts that still stand between it and Y):

- **Sign-up modes**: people joining through tavvi.app (comes with Sign in with Tavvi.app Account, above).
- **Bot protection**: ALTCHA is on the sign-up and contact forms; "Forgot your password?" in the app doesn't have the widget yet. Needs trying live with the bank's hub key set.
- **Email authentication**: publish SPF, DKIM and DMARC (`p=none`, then `p=quarantine`) for the sending domain; the app only checks them and alerts.
- **Email preferences**: only one optional email exists (the monthly reminder); add its kind to `EMAIL_KINDS` in `server/src/emails.js` when another is added.

## Money & locale

- **Per-user currency.** The currency is one site-wide setting (Site settings →
  Currency) and only covers 100-minor-unit currencies; distances stay in
  miles. A per-user currency, currencies without minor units (JPY) and
  kilometres would need per-user storage and converting stored rates.
- **Localization (i18n).** All UI strings and the generated PDF are English
  only; there's no translation layer.

## Reporting & export

- **Per-employer/cost-centre tagging.** Useful for anyone claiming mileage
  from more than one organisation in the same period.
- **Year-end / tax-year summary report**, distinct from the rolling claim
  periods, for self-assessment or annual expense reporting.

## Quality & operations

- **Report problems visitors hit in their browser, including the robot check failing**
  - **Why:** on 20 December 2026 MaindeePools' newsletter sign-up failed in visitors' browsers (the robot check couldn't load
    or solve its puzzle) and no log caught it, because the server never heard from the form.
  - **Robot check:** report when the check's script won't load, the puzzle can't be fetched, it errors or expires, or the
    form is sent without an answer, with the form's name and which step failed. The sign-up and contact forms have one now (1.2.13): report their failures too.
  - **The rest of the app:** also report pictures, scripts and styles that fail to load (including a page's code after an
    update), requests to the app's own server that fail or answer 5xx, forms whose sending fails, and pages that crash.
  - Reports go to the app's own error log, grouped like server errors and marked "browser", so Errors, Needs attention and
    the connector's `recent_errors` show them. One report per kind per page view, a limit per visitor on the server, and
    no form contents, email addresses or tokens. The report address needs no sign-in and no robot check.
  - Network Manager (built in the Knowledge Bank): flag any app whose form gets refusals but no passes for a day.
  - Test: block the check's script (or cdn.tavvi.app) in a browser test and confirm a "browser" error is logged.
  - Today: `client/src/report-errors.js` reports uncaught errors and rejected promises; failed loads and failed requests go unreported.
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

- **Push notifications** for a nearing claim-period deadline, or the admin
  alerts (which today are a bell in Settings and email), now that the app is
  already a PWA.
- **Shared/team rate presets**, so an admin can publish a rate that new
  users inherit by default instead of each person entering their own.
- **Journey import from a calendar.** Journeys can be imported from a CSV
  file; reading them from calendar entries would save retyping for people
  who plan visits there.

---

Have a suggestion not listed here? [Open a feature request](https://github.com/christopherdally/mileage-tracker/issues/new?template=feature_request.md) —
see [Contributing](README.md#contributing) in the README.
