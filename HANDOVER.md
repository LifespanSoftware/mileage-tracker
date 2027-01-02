# Handover

Where the project stands and what a new session needs to know. Written 24 November 2026, at version 1.2.1.
Read `ai_rules.md` as well: it holds the versioning rule. `README.md` covers how the app works and how to deploy it.

## State of the repository

- Everything is on `main`. There are no open pull requests and no unmerged work on any branch.
- `ccr-0d577575-2bf189` is the working branch Claude sessions have used. After a PR from it is merged it is restarted from `main`.
- `codex/monthly-report-cutoffs` and `codex/s3-report-archive` are old branches, fully merged. They can be deleted.
- `release-v1.0.0` has one commit not on `main` ("Finalize CHANGELOG for v1.0.0"). It only reworded the 1.0.0 changelog entry; nothing is lost by leaving it.
- Tags: only `v1.0.0` exists. `CHANGELOG.md` links 1.1.0, 1.2.0 and 1.2.1 to tags that have not been created, so those links are dead until they are.

## State of the live installation (24 November 2026)

Read through the Claude connector:

- Running 1.2.0. One user, 49 journeys, 9 fuel purchases.
- Backups: daily at 02:00 to S3, keeping 5. The last one (24 November 02:00) succeeded. The history lists two backups.
- "Forgot your password?" is off: `SMTP_HOST` is not set.
- One unresolved error: `Access Denied.` on the server, 23 November 15:01, once. It came from downloading a backup whose file was no longer in S3.
- One change request is waiting for approval in Settings → Claude connector: mark that error as resolved. It was filed by another Claude session. Nothing changes until an administrator approves or rejects it.

## What was done in this run of work

| PR | What |
| --- | --- |
| #6 | Receipt scanning fixed (it never started: bundling bug plus CDN files blocked by the security policy). Multiple vehicles. CSV export. Continuous integration. Two-step sign-in, password reset by email, activity log, rate limits kept in the database. |
| #7 | Journey import from CSV. Version 1.1.0. `ai_rules.md` versioning rule. |
| #8 | Claude connector with web sign-in, error log, changes that need approval, suggestions. "Backups to keep" on the Backups screen. Delete on backup history entries. Version 1.2.0. |
| #9 | "Backups to keep" also applies to the backup history, so entries from an earlier S3 location are cleared. |

## Working on it

**Rules**
- `ai_rules.md`: increase the version once on every day that changes are made, and only once. It lists every place the version appears.
- Add to `CHANGELOG.md` with each change. Update `README.md` when behaviour or settings change, and remove finished items from `ROADMAP.md`.
- The owner asks for a pull request and a merge explicitly. Don't open or merge one unasked.
- Lock files are not committed. `npm install` writes `package-lock.json`; delete it before committing.

**Running the tests**

```bash
cd client && npm install && npm test && npm run build
cd ../server && npm install --omit=optional
TEST_DATABASE_URL=postgresql://USER:PASS@127.0.0.1:5432/postgres npm test
cd ../e2e && TEST_DATABASE_URL=postgresql://USER:PASS@127.0.0.1:5432/postgres node run.mjs
```

- The database user must be allowed to create databases. Each API suite and the browser test get a fresh database and their own server (`server/test/harness.mjs`). `pg_dump` and `pg_restore` must be version 16.
- In a Claude cloud session the container is recycled between visits: reinstall the `node_modules`, start PostgreSQL (`service postgresql start`) and create a superuser for the tests again.
- Playwright is already installed in Claude cloud sessions; `e2e/app.test.mjs` loads it with `createRequire` so that works without `npm install` in `e2e/`. CI installs it itself.
- CI (`.github/workflows/ci.yml`) runs all three on every push and pull request.

**Things that will catch you out**
- **Bundling.** esbuild exposes a CommonJS package loaded with `await import()` only as `default`. That is what broke the receipt scanner. Import named exports statically, or use `.default`.
- **Updates without the updater.** Since 1.2.6, `updateStatus()` returns `present: false` with `kind` (`installKind()`: `INSTALL_KIND`, else `/.dockerenv` means docker, else node), `howTo` and a version check of its own: `checkForUpdate()` fetches `package.json` from `raw.githubusercontent.com/<UPDATE_REPO>/<UPDATE_BRANCH>` every six hours (on first look, from the hourly health check, or forced by Check now), cached in memory. Install and go back answer 409 with the how-to; the connector's request_update is refused the same way. Tests point `UPDATE_CHECK_URL` at a stand-in (the harness sets it to `off` by default so tests never reach GitHub).
- **Receipt scanner.** Since 1.2.6: `client/src/receipt-image.js` prepares the photo (find the paper as the largest bright patch, whiten the table around it, flatten the lighting, Sauvola black and white, measure the slant from the rows of print and straighten, scale so a line of print is about 34 pixels high, at most 8 megapixels); `receipt-scan.js` runs tesseract on it in up to three passes (`PASSES`: black and white as a single column, the greyscale, then black and white as one block, which keeps right-hand columns on their line) and stops once all four fields are found; `receipt-text.js` parses and checks litres × pence per litre against the money. It scans the original photo, not the stored copy (1800 px, JPEG): reading the stored copy lost small print. Tuned on 60 generated phone photos of ten UK receipt layouts (tilted, shadowed, small, on dark and white tables): date 57, amount 60, litres 60 and retailer 60 of 60 right, against 28, 44, 27 and 40 before, about 1.7 s each on a server CPU. The pure image steps are tested in `client/test/receipt-image.test.mjs`; `receipt-text.test.mjs` includes real OCR output from those photos.
- **Knowledge Bank.** `server/src/knowledgebank.js` goes through api.tavvi.app with the app key only (the older address and hub key were removed in 1.2.14). `post()` is fire-and-forget with a 4 s timeout; `test()` is cached; `aiAvailable()` caches for 10 minutes and is re-asked whenever the key changes. `server/src/ai.js` calls Claude with `@anthropic-ai/sdk` at `/v1/ai/anthropic` (model `claude-opus-5-5`, server-side fallbacks, a JSON schema for the fields) and checks every value before returning it. The photo goes to the server only from the "Read it with AI" button. Tests use a stand-in: `server/test/knowledgebank.test.mjs` and `e2e/run.mjs` (port 3297).
- **Network database.** Since 1.2.14: `networkdb.js` (hooks) and `networkdbcore.js` (the same file in every app that has PostgreSQL; the TypeScript apps have `networkDbCore.ts`). The choice, the sealed settings and the last copy are in the table `network_database` in the app's **own** database, never copied. `chooseDatabase()` runs before `migrate()` in `index.js`; `query()` throws until then, so a script that imports `db.js` must call it (or `useDatabase()`) first. It never falls back to the own database when that can't be read. A move locks the tables of the database being left until the process stops with exit code 75, so whatever runs the app must start it again (Docker's `unless-stopped` does). Nothing may write to the database after `useNetwork()` or `useOwn()` succeeds. `databaseFormat` 2 is only marked while on the network database (see `OWN_FORMAT` in `db.js`).
- **Admin screens.** Since 1.2.15 the shared admin work has no screens here: `client/src/network-manager.js` lists the Network Manager's pages, and `#errors`, `#checks`, `#activity` and `#features` show their link. The engines are driven by `/api/hub` (`hub.js`) and the connector. Tests do that work with signed calls: `server/test/network-manager.mjs`.
- **People.** Since 1.2.16: `people.js` holds the rules for blocking and deleting someone; Settings → Users, Delete my account and the hub's `people` group (Network Manager → People in apps) all use it.
- **Paid plans.** Since 1.2.18: `plans.js` (limits, storage, `overPlan`) on `appplans.js`, a compiled copy of the bank's
  `clients/app-plans.ts` (change it there). The hub's `plans` group sets them; off until the owner switches them on. `POST /api/sync`
  answers `plan` (kept in the device's `meta.plan`) and refuses a new row over the plan with `reason: 'plan'`; the device keeps that
  row (`rejected: 'plan'`) and sends it again each sync. `client/src/plan.js` says why before anything is saved.
- **Tavvi.app.** Since 1.2.14: everything hangs off `TAVVI_APP_KEY` (`tavviapi.js`). With no key nothing changes: `signInMode()` is `local`, the outbox queues nothing and `/api/hub` answers 503. Sign-in is `tavvi.js` on `@lifespan/account-client` (a tarball in `server/vendor`, which the Dockerfile copies before `npm install`). The app keeps its sign-in in local storage, so the callback hands over a one-time code (`/#tavvi?code=`) that only the browser holding the `mt_tavvi` cookie can swap at `POST /api/auth/tavvi`. An account with no password here has `NO_PASSWORD` as its hash. Tests: `server/test/fake-tavvi.mjs` stands in for Tavvi.app and the bank, for `tavvi.test.mjs` and `e2e/network.test.mjs`.
- **Browser tests** come in two parts: `ONLY=app` and `ONLY=network` (Tavvi.app and accessibility) `node run.mjs`; both use port 3297, so not at the same time.
- **Settings listeners.** `loadSettings()` waits for every `onSettingsChange` listener. `updates.js` writes its two files through promise chains, because two saves close together used to write the same temporary file at once.
- **Security policy.** The server's Content-Security-Policy allows nothing from other origins. Anything the app needs at run time has to be copied into the build (see how `client/build.mjs` copies the scanner files).
- **Dialogs.** React passes a nested dialog's `close` event to its parent. `Sheet` in `client/src/ui.jsx` checks the event target for that reason.
- **Sync.** When adding a new kind of synced row, raise `DATA_VERSION` in `client/src/store.js` so devices fetch rows an older copy of the app skipped past. The server keeps a field it is not sent (see `vehicle_id` in the sync upserts) so older copies of the app don't wipe it.
- **Sign-in limit in tests.** Sign-in is limited to 20 attempts per address per 15 minutes, counted in the database. A test suite that signs in more often than that from one address will start failing with 429.
- **Two-step codes in tests.** A code can't be used twice. After turning two-step on with the code for one time step, sign in with the next step's code or a recovery code.
- **Restore.** A restore keeps the backup history, the activity log, "Backups to keep", job runs, site settings and signed-in devices as they were before it. It disconnects Claude and puts change requests, suggestions and the error log back to the time of the backup.

## Known gaps

Not yet tested against the real thing:
- Receipt scanning with a real phone photo (only a generated receipt image).
- Password reset emails through a real mail provider (only a test mail server).
- Deleting a backup whose S3 bucket or prefix has changed, against real S3.

Worth fixing:
- `README.md`'s Settings screenshot predates vehicles, two-step sign-in and the connector.

Decisions made, in case they come up again:
- "Forgot your password?" emails the username when it is an email address, else the optional `users.email` (set by admins; `resetAddress` in api.js). With neither, nothing is sent and an admin resets the password.
- **Settings come from two places.** Code reads `setting('NAME')` (settings.js), never `process.env.NAME`, for anything on Site settings: a value saved in the app wins over the environment variable. Saved secrets are encrypted with a key from `SETTINGS_KEY`, else `JWT_SECRET`.
- **Sessions.** A sign-in token names its session (`sid`); `authenticate` refuses one whose session was signed out. Tokens from before 1.2.3 have no `sid` and stay valid until the password changes or "Sign out all other devices" is used. Bumping `token_version` still signs out every device at once.
- **Updater.** `scripts/proxmox/mileage-update.sh` runs on a Proxmox container, outside Docker, from a systemd timer. The app never controls Docker: it shares `/var/lib/mileage-updates` with the updater (`/updates` in the app; `UPDATE_DIR` to change it), writes `config.env` and `request`, and reads `status.json` and `update.log` (`server/src/updates.js`). After a successful update the updater replaces itself with the copy in the new code. `server/test/updater.test.mjs` runs it with `MU_*` variables pointing elsewhere and stand-ins for `docker` and `curl` (images are files, the running version is a file), against a local git repository. Since 1.2.4 (updater 4): each installed version is kept as the image `mileage-tracker:keep-<commit>` (the newest three plus the running one, listed in `.versions` in the shared folder); "Go back to this version" writes `action=goback` and `tag=` to `request`, and changes only the image, never the database (the schema only ever gains tables and columns, so keep it that way or going back breaks). Since 1.2.7 (updater 5), going back to anything but the newest version holds automatic updates (`.hold_at`, `.hold_by`, `.hold_from`, `.hold_to`; `hold` in `status.json`) until `action=resume` (the Status page's Resume button, `POST /api/admin/updates/resume`) or `mileage-update resume`; an install or going forward to the newest also clears it. The older `hold_sha` (skip only the version gone back from) is gone. **Database format:** `databaseFormat` in `server/package.json` (1 today). `migrate()` raises `meta.database_format` to it, never lowers it, and `/api/health` reports it as `database`. The updater stores each kept version's format (fifth column of `.versions`, from `server/package.json` at build time; 1 when missing) and refuses to go back to one below the database's; the app refuses it too (`readsDatabase` on each version). Raise `databaseFormat` in any release that changes the database so older versions can't run on it. The connector's `request_rollback` is the `go_back_version` change in `changes.js`, applied through `requestUpdate('goback')`; `app_status` builds its update block in `updatesOut()` in `connector.js`. While an update runs, `status.json` has `progress` (kind, target, steps, step), which the Status page follows; it survives the reload onto the new version through `sessionStorage` (`mt.update`). A systemd path unit starts the updater as soon as `request` appears; an older updater adds it to itself on its first tick after updating. Automatic updates are the default (`UPDATE_MODE` unset means `auto`). Since 1.2.6 the `UPDATE_*` settings are changed in the Updates panel on the Status page (Change), not on Site settings; they are still site settings underneath (`PUT /api/admin/settings`), and `updateStatus()` reports mode and window from the saved settings rather than from `status.json`, so a change shows at once. Since 1.2.5 they wait for a safe moment: the window is `UPDATE_TIME` to `UPDATE_UNTIL` (default two hours later, may cross midnight); the app writes `ready.txt` every minute (`at=` epoch seconds and a `wait=` line per reason, from `waitReasons()` in updates.js), and a file older than five minutes counts as the app not answering; the updater adds its own reasons (disk under 2 GB, GitHub's check runs failed or still running, read from the API with the token if there is one, so a private repository on a deploy key shows them as unknown and they don't block). A version that failed to install automatically (`auto_failed_sha`) isn't tried again by itself. "Someone using the app" means a change made through the API in the last 15 minutes (`noteUse` in index.js), not just having it open, because the app syncs every two minutes while open. GitHub access: a deploy key (`/etc/mileage-update/deploy_key`, fetched over SSH with GitHub's ed25519 host key pinned in the script) wins over a token (`/etc/mileage-update/token`, sent as an HTTP header). The deploy key path hasn't been tried against a real private repository yet: Claude's sandbox rewrites SSH GitHub addresses to HTTPS.
- **Update available bar.** Since 1.2.9: `client/src/update-banner.js` (pure, tested in `client/test/update-banner.test.mjs`) and `useUpdateNotice`/`UpdateBar` in `App.jsx` show admins a bar on every screen while `GET /api/admin/updates` says `available`, read on opening the app, every 10 minutes and after visiting Status. × stores the version's sha (or version) in `localStorage` (`mt.update-banner-hidden`). Update now opens `#status?install=1`, which the Updates panel turns into its usual confirm once. `whatsNew` in the update status comes from the new version's `CHANGELOG.md`, fetched beside the `package.json` the check reads (`UPDATE_CHECK_URL` with `CHANGELOG.md` in its place), once per version.
- **Public pages (1.2.12).** `server/src/pages.js` (pure HTML, tested in `server/test/pages.test.mjs`) and `support.js` answer `/help`, `/privacy`, `/terms`, `/cookies`, `/accessibility`, `/status` and the contact form's POST `/contact` before the app's static files; they carry noindex too. `support.js` also holds the feedback, announcements, export, delete-account and `PUT /api/hub/legal` routes (`server/test/support.test.mjs`; `HUB_API_KEY` is the bank's key). The 1.2.12 server suite hasn't been run against PostgreSQL (none in that session).
- **Kept out of search.** The sign-in app has no indexable pages. `X-Robots-Tag: noindex, nofollow` is in `SECURITY_HEADERS` (http.js), so every answer carries it; `client/index.html` and the connector's sign-in page have the robots meta tag; `/robots.txt` is answered by the server (`sendRobots`), not a file in the build. `server/test/search.test.mjs` fetches the pages as Googlebot without JavaScript and checks all three.
- **Public sign-up (1.2.13).** `server/src/signup.js` (routes `/welcome`, `/signup`, `/confirm`, `/unsubscribe`; approve/reject, email preferences, the reminder job) with `botcheck.js` (ALTCHA through the bank plus honeypot, signed fill time, per-address limit; refused forms get the success page), `emails.js` (the one email template and signed unsubscribe links) and `emailauth.js` (DNS check of SPF/DKIM/DMARC). `SIGNUP_MODE` (closed, invite, approval, open; default invite). Self-signed-up users have `email_confirmed=false` until `/confirm`; `checkSignIn` refuses them (and `pending_approval`). `serveStatic` serves `index.html` only for `/` and `/index.html`: everything else unknown is a real 404 page. Tests: `emails.test.mjs` (pure) and `signup.test.mjs` (server, with the SMTP sink). Set `EMAIL_AUTH_CHECK=off` to skip the DNS look-ups (the test harness does).
- **Visitors and page speed.** Since 1.2.14: `client/public/speed.js` (a plain file, loaded by the app and by `shell()` in pages.js) sends one beacon when a page opens and one when it is left to `POST /api/public/visit`; `server/src/visitors.js` turns them into counts in `usage_counts` (`visit:…` kept 400 days, `speed:…` 90), so there is no table of its own. `GET /api/admin/visitors` and the connector's `page_speed` read them. The privacy text says exactly what is counted: change both together. `e2e/speed.test.mjs` (`ONLY=speed`) fails when a main page is slow or jumps, and the counter skips automated browsers, so that test pretends to be a phone.
- **Passkeys.** Since 1.2.10: `server/src/webauthn.js` (Node crypto, no library; tested in `server/test/webauthn.test.mjs`, flow in `security.test.mjs`) checks registration (the browser sends `getPublicKey()` SPKI, no attestation, so no CBOR) and sign-in assertions (ES256, RS256, EdDSA; user verification required; counter must rise when non-zero). A passkey replaces the authenticator code as the second step, so it needs `totp_enabled`; disabling or an admin reset deletes them. Challenges live in `passkey_challenges`, used once. The rpId is `APP_URL`'s host, else the `Host` header, so changing the address orphans passkeys. The connector's sign-in page still asks for a code only. The 'passkeys' API tests have not been run against PostgreSQL yet.
- **Alerts** come from `raiseAlert` (alerts.js): errors.js raises one when an error is new or comes back, and the hourly health-check job for disk, overdue backups, unreadable keys and updates. A job failure is logged as an error, so it alerts through that.
- **SMB tests** need a real share: the settings suite tests SMB only with `SMB_TEST_SHARE`, `SMB_TEST_USER` and `SMB_TEST_PASSWORD` set (`apt install samba smbclient` and a share is enough). CI skips it.
- **Maintenance mode** is checked in `index.js` before any `/api/` route: only admins (and sign-in itself) get through, everyone else gets 503 with `maintenance: true`, which the app treats like being offline.
- Authenticator secrets are stored unencrypted, so they are in every backup. Encrypting them with `JWT_SECRET` would lock everyone out if that secret changed.
- The connector cannot change anything directly. It files requests that an administrator approves in the app. The one exception is `run_checks`, which runs the automatic checks; it changes no data or settings.
- **Automatic checks.** Since 1.2.19 `server/src/feature-checks.js` tries each feature as made-up people (`automatic-check-1` and `-2`), who are deleted again, and keeps the last result in `feature_checks`. The `feature-checks` job runs them at 04:00 and a minute after a start; the tests put that off with `CHECKS_AFTER_START_SECONDS` so the made-up people don't turn up in other tests. `GET /api/hub/checks`, the connector's `checks` and `run_checks`, and Needs attention read the results. The release checklist is gone; its tables (`checklist_marks`, `checklist_checks`) are no longer used. Older changelog entries still have their Try it lists, which What's new leaves out.
- Suggestions left through the connector are stored in the app, not written to the repository, because the app has no access to GitHub. A Claude session in the repository with the connector attached reads them with `list_suggestions`, adds them to `ROADMAP.md` and calls `mark_suggestion_added`.

`ROADMAP.md` has the backlog of features not yet built.

## Moving the repository to an organisation

GitHub redirects the old address after a transfer, so clones and links keep working, but these should be updated to the new owner:

- The repository address appears in `README.md` (feature request and issue links), `CHANGELOG.md` (the comparison links at the bottom), `ROADMAP.md` (feature request links) and `client/src/screens/More.jsx` (the GitHub link at the bottom of Settings).
- The deployment (Dokploy) pulls from the repository. Point it at the new address and reconnect its GitHub access for the organisation.
- Claude sessions reach the repository through the Claude GitHub App. Install it on the organisation and allow this repository, or new sessions won't be able to read or push.
- Check that GitHub Actions is enabled for the repository under the organisation's settings, or CI stops running.
- The Claude connector is part of the deployed app and is not affected by the move.
