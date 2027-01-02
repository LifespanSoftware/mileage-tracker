# Mileage Tracker

[![Version](https://img.shields.io/badge/version-1.2.19-blue)](CHANGELOG.md) [![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

A self-hosted, mobile-first app for logging business mileage and producing monthly claim PDFs.

- **Installable phone app (PWA)** that works with no signal. Journeys are saved on the phone and sync when you're back online.
- **Syncs across devices** through your own PostgreSQL database.
- **Daily entry** by odometer readings (start and end) or by miles, with an optional different rate per journey.
- **Currency.** Pounds by default; an admin can choose euro, dollars or Swiss francs under Settings → Site settings → Currency.
- **Rates that change over time.** Each person keeps their own pence-per-mile rates with start and end dates. Adding a new rate offers to end the previous one the day before.
- **PDF claim** for any dates: this claim period, last period, or custom dates. Claim periods can start on any day of the month (e.g. 26th to 25th). The PDF shows the workings: miles × rate for each rate period, the rates in force, every journey, and signature lines.
- **Fuel log with receipts.** Record what you paid at the pump (amount, litres, odometer, where) and attach receipt photos or PDFs, even offline. Photos are shrunk on the phone, stored in the database (so they're in every backup) and viewable on all your devices. Reports and the PDF compare fuel paid with the mileage claimed; the photos themselves stay out of the PDF. Scan receipt reads the date, amount, litres and retailer from a photo, on the phone (nothing is sent anywhere): it crops, straightens and cleans up the photo first, checks litres against the price per litre and the amount, and shows you what it read to correct before saving.
- **More than one vehicle.** Keep a list of the vehicles you drive for work and pick one on each journey and fuel entry. The start reading carries on from that vehicle's last journey, and a report can cover all of them or just one.
- **Spreadsheet export and import.** Download the journeys and fuel behind any report as CSV files for a spreadsheet or accounting software, and import journeys from a CSV file if you kept them in a spreadsheet before.
- **No sign-up.** Sign in with an email address (or a plain username). Admins create accounts, reset passwords, disable or delete users. Anyone given a password by someone else must choose their own at first sign-in.
- **Account security.** Optional two-step sign-in with any authenticator app (plus one-off recovery codes), and passkeys as a quicker, phishing-resistant alternative to the code, "forgot my password" by email when you configure SMTP, sign-in attempt limits that survive restarts, and an activity log for admins of account and backup changes.
- **Claude connector.** Add the app to Claude as a custom connector by signing in on a web page (no token to paste). Claude can then check the app's status and errors, suggest improvements, and ask for changes that an admin approves in the Network Manager before anything happens.
- **Backups** with `pg_dump` to the server, to S3 (or any S3-compatible storage), or both. Daily schedule, manual backups, download and one-click restore from the admin screen.

## Screenshots

<table>
<tr>
<td><img src="docs/screenshots/log.png" width="200" alt="Log screen: today's claim total and a form to add a journey"><br><sub><b>Log</b> — add a journey or fuel entry, see the running claim total</sub></td>
<td><img src="docs/screenshots/journeys.png" width="200" alt="Journeys screen: a month's list of logged journeys"><br><sub><b>Journeys</b> — every journey by month</sub></td>
<td><img src="docs/screenshots/fuel.png" width="200" alt="Fuel screen: fuel paid compared with the mileage claim"><br><sub><b>Fuel</b> — fill-ups compared with the claim</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/rates.png" width="200" alt="Rates screen: pence-per-mile rates with start and end dates"><br><sub><b>Rates</b> — pence-per-mile rates over time</sub></td>
<td><img src="docs/screenshots/report.png" width="200" alt="Report screen: claim worked out by rate period, compared with fuel paid"><br><sub><b>Report</b> — the claim worked out, ready to become a PDF</sub></td>
<td><img src="docs/screenshots/settings.png" width="200" alt="Settings screen: sync status, profile, password, admin links and the app version"><br><sub><b>Settings</b> — sync, profile, admin, and the app version</sub></td>
</tr>
</table>

## Getting started

Three ways to run it, from quickest to most "real deployment":

1. **[Quick start (Docker)](#quick-start-docker)** below — one `docker compose up` on your own machine or server, Postgres included.
2. **[Dokploy](DOKPLOY.md)** — point Dokploy at this repo for a managed deployment with HTTPS and backups. To move it to a Proxmox LXC container later, see [A copy on Proxmox](DOKPLOY.md#a-copy-on-proxmox-from-the-dokploy-installation).
3. **[Development](#development)** — run the client and server directly with Node, without Docker.

## Quick start (Docker)

Requires [Docker](https://docs.docker.com/get-docker/) and Docker Compose (bundled with Docker Desktop and modern Docker Engine installs).

```bash
git clone <this-repository-url>
cd mileage-tracker
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD, JWT_SECRET and ADMIN_PASSWORD at minimum
openssl rand -hex 24      # good POSTGRES_PASSWORD
openssl rand -base64 48   # good JWT_SECRET

docker compose up -d --build
```

Open `http://<server>:3000` (or the `APP_PORT` you set) and sign in with `ADMIN_USERNAME` (default `admin@example.com`) and `ADMIN_PASSWORD`. The first admin is created only when the database has no users, and is asked to choose a new password straight away. Change `ADMIN_USERNAME` in `.env` before first start if you'd rather use your own address.

See `.env.example` for every setting, with defaults and generator commands.

### Environment variables

All settings are read from `.env` (see `.env.example` for the full list with defaults and generator commands).

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `POSTGRES_PASSWORD` | yes | — | Password for the `mileage` Postgres user (Docker Compose only) |
| `DATABASE_URL` | yes* | — | Full Postgres connection string (set automatically by `docker-compose.yml`; set it yourself when running the server directly) |
| `JWT_SECRET` | yes | — | Signs session tokens. 32+ random characters |
| `ADMIN_USERNAME` | no | `admin@example.com` | Username/email for the first account, created only when the database has no users |
| `ADMIN_PASSWORD` | yes, first run only | — | Password for that first account (8+ characters). Not needed once a user exists |
| `ADMIN_NAME` | no | `Administrator` | Display name for the first account |
| `SESSION_DAYS` | no | `60` | How long a sign-in lasts |
| `APP_PORT` | no | `3000` | Host port the app is published on (Docker Compose) |
| `TRUST_PROXY` | no | `false` | Set `true` behind a reverse proxy (Caddy, nginx, Traefik, Dokploy). Sign-in limits and the activity log use the visitor's address, so this must be right |
| `APP_URL` | for password reset emails; recommended for the Claude connector | — | Public address of the app, e.g. `https://mileage.example.com`. Used for the link in reset emails and for the addresses the Claude connector gives out |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | for password reset emails | port `587` | Mail server for "Forgot your password?". Leave `SMTP_HOST` empty to keep that feature off |
| `TZ` | no | `Europe/London` | Timezone for backup scheduling and timestamps |
| `DOMAIN` | HTTPS profile only | — | Public domain for the Caddy HTTPS profile |
| `BACKUP_TARGET` | no | `local` | `local`, `s3`, `smb`, or several separated by commas (`both` means `local,s3`) |
| `BACKUP_TIME` | no | `02:00` | Daily backup time, or `off` |
| `BACKUP_KEEP` | no | `30` | Backups kept per location, until an admin sets the number in Settings → Backups |
| `TAVVI_APP_KEY`, `SIGN_IN_MODE`, `TAVVI_ADMIN_TWO_STEP`, `TAVVI_CLIENT_ID`, `TAVVI_API_URL` | no | sign-in `local`, client `mileage`, `https://api.tavvi.app` | This app's key from the Network Manager and how people sign in (`local`, `both`, `tavvi`). See [Tavvi.app](#tavviapp). Can be set in Site settings instead |
| `S3_BUCKET`, `S3_PREFIX`, `S3_REGION`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`, `S3_SSE`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | only if using S3 | — | S3 (or S3-compatible) backup storage |

\* `docker-compose.yml` builds `DATABASE_URL` for you from `POSTGRES_PASSWORD`; it only needs setting by hand when running the server outside Docker (see [Development](#development)).

### HTTPS (needed on phones)

Phones only install the app and enable offline mode over HTTPS. The included Caddy service gets a certificate automatically:

1. Point a DNS record (e.g. `mileage.example.com`) at the server and open ports 80 and 443.
2. In `.env` set `DOMAIN=mileage.example.com` and `TRUST_PROXY=true`.
3. `docker compose --profile https up -d --build`

Then on the phone, open the site and choose **Add to Home Screen** (iPhone: Share menu; Android: browser menu or the install prompt).

If you already run nginx or Traefik, proxy to the `app` container on port 3000 instead and set `TRUST_PROXY=true`.

The app keeps itself out of search engines: every page has `<meta name="robots" content="noindex, nofollow">`, every answer has an `X-Robots-Tag: noindex, nofollow` header, and `/robots.txt` disallows everything. A proxy in front doesn't need to add anything.

## Using it

| Tab | What it's for |
| --- | --- |
| Log | Odometer of miles this claim period, the amount so far, fuel paid, and a form to add a journey or fuel. The start reading fills in from your last end reading. With two or more vehicles, a Vehicle picker appears on the form. |
| Journeys | Every journey by month. Tap one to edit or delete it. Search finds journeys with every word you type in their description, vehicle, date ("november", "05/11/2026"), miles or odometer readings, across all months. Import adds journeys from a CSV file with a heading row: it needs Date and Miles (or Start odometer and End odometer) columns, uses Journey and Vehicle columns if present, reads dates day-first, and skips journeys you already have. |
| Fuel | Fill-ups with receipt photos, and fuel paid compared with the claim for this period. Search works as on Journeys, by retailer, vehicle, date, amount or litres. |
| Rates | Your pence-per-mile rates with start and end dates. Warns about overlaps. |
| Report | Choose dates (and one vehicle, if you have several), see the workings, download or share the PDF, or download the journeys and fuel as CSV. Set which day your claim periods start. |
| Settings | Sync status, your name and vehicles (shown on the PDF), password, and for admins: Users and Backups. The app version is shown at the bottom of this screen. |

**Keyboard shortcuts** (on a computer; ⌘ instead of Ctrl on a Mac):

| Keys | What they do |
| --- | --- |
| Ctrl+S | Save what you're working on, as its Save button would: the open form, the form the cursor is in, or the only form on the page. Never the browser's "Save page as". |
| / or Ctrl+K | Go to the search box on Journeys or Fuel |
| Ctrl+F | The same on Journeys and Fuel (older months aren't on the page until you search). Press it again for the browser's own find. |
| Esc | Clear the search, or close a form |

**How the amount is worked out:** journeys are grouped by the rate that applies on their date (or their own custom rate). Each group is *total miles × pence per mile*, rounded to the penny once. The claim is the sum of the groups. Journeys on dates with no rate are listed but not claimed, and flagged in red.

## Offline and sync

- Everything is stored on the phone (IndexedDB) first, so saving never waits for the network.
- The app syncs on start, a moment after each change, when the connection returns, when you reopen it, and every 2 minutes.
- If the same journey is edited on two devices, the most recent edit wins. Deletes sync to every device.
- Sign-ins last `SESSION_DAYS` (default 60) so the app keeps working offline. Changing a password, or an admin disabling an account, signs out every other device.
- After a backup is restored, each device downloads a fresh copy on its next sync. Edits that were still waiting on a phone are kept and uploaded.

## Backups

Configure in `.env`:

| Setting | Meaning |
| --- | --- |
| `BACKUP_TARGET` | `local`, `s3`, `smb`, or several separated by commas (`both` means `local,s3`) |
| `BACKUP_TIME` | Daily time, e.g. `02:00` (uses `TZ`). `off` to disable. |
| `BACKUP_KEEP` | Number of backups kept in each place (oldest deleted). Only the starting value: once an admin sets "Backups to keep" in the app, that number is used instead |
| `S3_BUCKET`, `S3_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | S3 settings |
| `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` | For Backblaze B2, Wasabi, Cloudflare R2, MinIO and others |

Local backups live in the `backups` Docker volume. From **Settings → Backups** an admin can back up now, download any backup, or restore one (type `RESTORE` to confirm; a safety backup of the current data is taken first).

**Backups to keep** on that screen sets how many are kept in each place (1 to 365). When there are more, the oldest are deleted: after every backup, and straight away when you lower the number. Deleted backups can't be brought back, and they leave the history list. The number applies to the history as well as to the files found in the folder or bucket, so backups made under an earlier S3 bucket or prefix are counted and deleted too.

**Delete** on a history entry deletes that backup's file and removes the entry. If the file can't be deleted (for example the S3 bucket or backup folder has changed since it was made), the entry is still removed and you're told the file was left where it was.

Restore from the command line instead:

```bash
docker compose cp ./mileage-2026-10-13_01-00-00-000-ab12cd.dump app:/tmp/restore.dump
docker compose exec app sh -c 'pg_restore --clean --if-exists --no-owner --single-transaction -d "$DATABASE_URL" /tmp/restore.dump'
docker compose exec db psql -U mileage -c "UPDATE meta SET value = gen_random_uuid()::text WHERE key='data_epoch'"
```

The last line tells devices to re-download.

## Claude connector

The app has a built-in connector (an MCP server) so that Claude can help look after it.

**Connecting.** In the app go to Settings → Claude connector and copy the address shown (your site's address followed by `/mcp`). In Claude, add a custom connector with that address. Claude opens a Mileage Tracker sign-in page; sign in as an administrator (with your two-step code if you use one) and it's connected. There is no token to create or paste. The site must be on HTTPS, and `APP_URL` should be set to its public address (or `TRUST_PROXY=true` behind a proxy) so the addresses the connector gives out are right.

**What Claude can see.** The app's status (with the same "Needs attention" list as the Status page, and the update state: what's running and available, what the updater is doing, whether automatic updates are held, and which kept versions can be gone back to), the error log, the activity log, backups, scheduled jobs, the automatic checks and the list of users. It never sees anyone's journeys, fuel or receipts.

**Errors.** The app keeps an error log: failures on the server, in background jobs (scheduled backups, email) and crashes in the app on people's phones. Repeats are counted on one entry and entries are kept for 90 days. Admins read and resolve them in the Network Manager (Health → Errors).

**Automatic checks.** Claude can read each feature's last result (`checks`), run them all now (`run_checks`, which needs "Let Claude suggest and request changes"), and try something else on the live app once (`probe`).

**Changes need your approval.** With "Let Claude suggest and request changes" switched on, Claude can ask for the newest version to be installed (`request_update`), to go back to a kept version (`request_rollback`), for a backup to be run, the number of backups to keep to be changed, an account to be blocked from or allowed to sign in, or an error to be marked resolved. A request does nothing by itself: it waits in the Network Manager (To-do & approvals) with what will happen and why, until an administrator approves or refuses it. Everything is recorded in the activity log.

**Suggestions for the roadmap.** Claude can also leave improvement ideas, feedback and bug reports. They are listed there too. The app can't write to the GitHub repository itself, so they get into `ROADMAP.md` when Claude is working in the repository with the connector attached: it reads the new suggestions, adds them to the roadmap and marks each one as added. You can also mark or dismiss them yourself.

**Disconnecting.** Settings → Claude connector lists what is connected, by whom and when it was last used; Disconnect cuts it off at once. A connection also stops working if the administrator who made it is blocked or stops being an administrator. Restoring a backup disconnects Claude and puts requests and suggestions back to how they were at the time of the backup.

## Tavvi.app

One key joins the app to its owner's Tavvi.app network. In the Network Manager open Apps → Mileage Tracker, make an app key and switch on Sign-in, Hub, Memory, AI and Pictures. Save the key under Site settings → Tavvi.app, press **Test Tavvi.app** and enter the three addresses it shows (callback, sign-out, events) in the Network Manager. Then choose how people sign in: password here (default), both, or Tavvi.app only.

- **Sign in with Tavvi.app Account.** An existing account is found by its confirmed email address and linked once its password is given. Someone new needs an invite (here or there), unless sign-up is open. Administrators need two-step sign-in at Tavvi.app, and nobody can skip two-step they switched on here.
- **Locked out?** With Tavvi.app only, no password works, because it would skip Tavvi.app's two-step. If Tavvi.app is down, run `npm run create-admin` on the server: the password you give works at `https://your-site/#local` for 24 hours, or until that administrator signs in with Tavvi.app.
- **People.** Network Manager → People in apps lists everyone here with their role, when they joined and how many journeys they have (never the journeys), and can approve, block, download the data of or delete them, by the same rules as Settings → Users.
- **The hub.** The Network Manager calls `/api/hub` with a signature made from the same key, and the app sends it events every minute (Scheduled jobs → Send events to the Network Manager). Nothing is sent or answered without a key.
- **What never leaves:** journeys, fuel, receipts, reports and problem-report screenshots.

## Network database

By default the app keeps its data in the PostgreSQL database beside it. With the Tavvi.app key set and **Network database** switched on for the app in Network Manager → Apps, Site settings → Network database can move it to a database of its own on the network's server:

1. **Copy the data** takes a backup, then copies every table and counts the rows on both sides. Nothing changes for anyone, and it can be repeated.
2. **Use the network database** copies once more with the app's tables locked, so nothing written meanwhile is lost, and restarts the app there (about a minute). Everyone stays signed in.
3. For 30 days, **Use its own database again** copies everything back, including what was done since, and restarts.

While the app runs there, the Network Manager backs it up every night, Back up now asks it for a backup, and so does the updater before each new version. Restore a backup on Network Manager → Database → Backups. Versions from before 1.2.14 can't be gone back to until the app is on its own database again: they would start on the old data. Keep `DATABASE_URL` and the `db` service: the app's own database remembers which one is in use, and is the way back.

## Knowledge Bank

The owner's Knowledge Bank is the shared memory and AI hub used by the other Lifespan apps. With a [Tavvi.app](#tavviapp) key set, and Memory and AI switched on for the app in the Network Manager, this works by itself; there is nothing else to enter.

- **Feedback.** When an admin approves or rejects something Claude asked for, or marks one of Claude's suggestions as added, the bank is told, so Claude learns what the owner wants.
- **Remember.** The connector's `remember` tool (needs "Let Claude suggest and request changes") keeps a lasting preference, fact or lesson in the bank.
- **Read it with AI.** When the bank has Claude ready and the "Read receipts with AI" feature is on, the receipt review sheet has a **Read it with AI** button. Only then does the photo leave the phone: the server sends it through the hub to Claude, which reads the date, amount, litres and retailer. What it reads replaces the scanner's and is marked "Read by AI"; a field it couldn't read keeps the scanner's. The app holds no AI key of its own, and the bank decides which apps may use AI and how much.

Nothing is sent without the app key. If the bank stops answering, Needs attention says so and everything else carries on.

## Public sign-up

By default accounts are made by an admin or an invite. Site settings → Sign-up (`SIGNUP_MODE`) can open it: **closed**, **invite** (default), **approval** (anyone can ask; an admin approves under Settings → Users) or **open**. Sign-up needs email set up, because new people confirm their email address with a link before they can sign in (`/signup`, `/confirm`). Public pages with no sign-in: `/welcome` (the landing page, the only page open to search engines), `/signup`, `/help`, `/privacy`, `/terms`, `/cookies`, `/accessibility`, `/status`, each with the same footer. Any other unknown address answers 404.

The sign-up and contact forms are protected by the Knowledge Bank's ALTCHA once the Tavvi.app key is set (the answer is checked with it), plus a hidden field, a minimum fill time and a limit per address. Every email uses one branded template with a plain-text part. Optional emails (the monthly claim reminder) can be switched off under Settings → Help and your data, or with the one-click link in the email. Site settings → Email → "Check SPF, DKIM and DMARC" shows which DNS records are missing for the From address.

## Admin tasks

Settings → Administration has, besides Users, Backups and the Claude connector, the screens below. The work every Lifespan app shares is in the [Network Manager](https://ai.lifespansoftware.com/network/), which reaches this app through `/api/hub` once the app key is set and the app's address is saved in Network Manager → Apps: messages and problem reports, announcements, to-do and approvals, errors, the activity log, updates, the automatic checks and switches. Settings → **Network Manager** links to each. The screenshots people send with a problem report can be downloaded there too.

- **Status.** Starts with what needs attention: unresolved errors, a failed or overdue backup, a failed job, a nearly full disk, changes from Claude waiting for approval, and features that have stopped working. Each links to the screen that deals with it. Then the version, uptime, database, disk and how much the app is used. The number next to Status on Settings counts the problems, not the to-dos.
- **Scheduled jobs.** The daily backup (at `BACKUP_TIME`) and the daily tidy-ups of unused receipt photos and expired sign-in records, with the next run, the last result, earlier runs and Run now. The tidy-ups also run when the server starts.
- **Site settings.** The site address, email (with Send test email and "Send alerts to"), where and when backups go, the S3 settings (with Test S3), and an SMB share (with Test SMB). A value saved here replaces the environment variable of the same name straight away, with no restart; Clear puts the environment's value back. Passwords and keys are stored encrypted (AES-256-GCM, with a key from `SETTINGS_KEY`, else `JWT_SECRET`) and never shown again. If that key changes, saved secrets can't be read: the Status page says so and they need entering again. Site settings are kept as they are when a backup is restored.
- **Maintenance mode** (Network Manager → Switches). Only admins can sign in and use the server; everyone else sees your message on the sign-in screen and in the app's sync bar. The app keeps working on their devices and syncs when you turn it off. `/api/health` still answers, with `"maintenance": true`. Admins see a reminder bar while it's on.
- **SMB share as a backup place.** A Windows shared folder, a NAS or a Samba server: set the share (`//server/share`), a folder on it, and a user and password on Site settings, then choose it under "Back up to" alone or with the others. Backups on the share are kept, deleted and restored like the others. The password goes to `smbclient` in a file only the app can read.
- **Alerts.** A bell on Settings shows new and returning errors, a nearly full disk, an overdue backup, saved keys that can't be read and updates. Anything more than news is also emailed to the addresses under "Send alerts to" on Site settings. The same alert isn't repeated while it's unread and less than a day old; an hourly health check (on Scheduled jobs) looks for the disk, backup and key problems.
- **Feature flags** (Network Manager → Switches). Switch off, for everyone, reading receipts with the camera, importing journeys, the report archive, "Forgot your password?" and invites, and back on. Nothing is deleted; the server refuses the report archive, password reset and invites while they're off.
- **Updates** (on the Status page). On a Proxmox container made by `scripts/proxmox/mileage-lxc-from-dokploy.sh`, the updater (`scripts/proxmox/mileage-update.sh`) checks GitHub every six hours. Automatic updates are on by default and wait for a safe moment: inside a quiet time (03:30 to 05:30 unless changed with Change in the Updates panel, where they can also be set to only tell you, or not to check), with nothing running (a backup or scheduled job), nobody having changed anything for 15 minutes, maintenance mode off, the last backup having worked, 2 GB free on the disk (Docker's build leftovers are cleared after each update, and first when it's short), and GitHub's checks (CI) passed on the new commit (failed checks that are run again count once they pass). Until the window closes it tries again every two minutes, and the Status page shows what it is waiting for. The app tells the updater what it's doing by writing `ready.txt` to the shared folder every minute; `mileage-update safe` on the container says whether now is a safe moment. The Status page shows the running and newest versions and how the last update went; Check now, Update now with its progress, and going back are in the Network Manager (Health → Updates). Each update backs up the database first and goes back to the previous version by itself if the new one doesn't start. The last few versions installed are kept on the container (as Docker images), and can be gone back to there: that changes the app only, after a database backup, and the data stays as it is. Going back holds automatic updates until you press **Resume** there (installing a version by hand, or switching forward to the newest, also ends the hold); Needs attention shows the hold meanwhile. A kept version that can't read the database as it is now (a newer version changed it) can't be gone back to. On the container, `mileage-update versions` lists them, `mileage-update goback <tag>` goes to one and `mileage-update resume` resumes automatic updates. A private repository is read with a read-only deploy key (`mileage-update deploy-key` on the container), or a token. Without the updater (Dokploy, Docker Compose, or Node on its own) the app can't update itself, so the Updates panel shows the running version and the newest on GitHub (the app checks every six hours itself; a private repository can't be checked this way), says which way it's installed, and gives the steps for that: press Deploy in Dokploy, or `git pull` then `docker compose up -d --build`, or the Node build and restart. The bell and Needs attention say when a new version is out. The compose files set `INSTALL_KIND` (`docker` or `dokploy`); for a Dokploy Dockerfile app set `INSTALL_KIND=dokploy` yourself. Without it, a Docker container counts as Docker Compose and anything else as Node.
- **Checks** (Network Manager → Checks). Every night and a minute after an update, the app tries each of its features as a made-up person, who is deleted again, and lists which work. There is nothing to tick off.

Everyone can open **What's new** from the version number at the bottom of Settings: the changelog of the version that is running.


- **Locked out?** Create or reset an admin from the server:
  `docker compose exec app npm run create-admin -- admin 'new-password'`
  This also turns off two-step sign-in for that account. With Tavvi.app only, sign in at `/#local` within 24 hours.
- **Add a person:** Settings → Users → Invite by email sends them a link to choose their own password (it works for 7 days; Send the invite again replaces it). Or Add user, then give them their username and password.
- **Forgotten password:** with `SMTP_HOST` and `APP_URL` set, the sign-in screen shows "Forgot your password?", which emails a link that works once for an hour. It goes to the username when that is an email address, otherwise to the optional email address saved for the account (Settings → Users → Edit); with neither, set a new password in Settings → Users.
- **Two-step sign-in:** each person turns it on in Settings with an authenticator app and saves their recovery codes. They can then add passkeys (fingerprint, face or screen lock) to sign in without typing a code; this needs the site on HTTPS (or localhost), and `APP_URL`'s host is the passkey's domain, so changing the address makes existing passkeys stop working. If someone loses both, edit them in Settings → Users and tick "Turn off their two-step sign-in".
- **Signed-in devices:** each person sees where they're signed in under Settings → Signed-in devices, and can sign out one device or all the others. Sign out on a device ends its session on the server too.
- **Who did what:** the activity log (Network Manager → Health → Activity) lists account and backup changes with who made them, when and from which address. It is kept for two years and survives a restore.
- **Someone left:** untick "Can sign in" to keep their records, or delete the user to remove their journeys and rates too.

## Development

Requirements: Node 20+, PostgreSQL 14+ (and `pg_dump`/`pg_restore` on the PATH for backups).

```bash
# client
cd client && npm install && npm test && npm run build
cp -r dist ../server/public

# server
cd ../server && npm install
DATABASE_URL=postgresql://user:pass@localhost/mileage \
JWT_SECRET=$(openssl rand -base64 48) ADMIN_PASSWORD=adminpass123 BACKUP_DIR=./backups \
npm start
```

### Tests

```bash
cd client && npm test          # unit tests: claim maths, periods, receipt text, CSV export and import, PDF

# API tests (including search.test.mjs, which fetches each page's HTML without running JavaScript and
# checks it is kept out of search). Each suite gets a fresh database and its own server, so the user must be
# allowed to create databases. Needs pg_dump/pg_restore of the same major version as the server.
cd server && TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/postgres npm test

# Browser test of the built app (sign-in, vehicles, journeys, receipt scan, exports, second device,
# two-step sign-in, password reset by email, backups, activity log, Claude connector).
cd client && npm run build
cd ../e2e && npm install && npx playwright install chromium
TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/postgres npm test
```

All three run on every push and pull request (`.github/workflows/ci.yml`).

### Project layout

```
server/            Node API (built-in http, scrypt passwords, signed tokens; uses pg, nodemailer and the Tavvi.app sign-in client in server/vendor)
  src/api.js       Login, users, sync, backups endpoints
  src/totp.js      Authenticator-app codes for two-step sign-in
  src/webauthn.js  Passkey (WebAuthn) checks, using Node's crypto
  src/ratelimit.js Attempt limits, counted in the database
  src/audit.js     Activity log
  src/errors.js    Error log
  src/connector.js Claude connector: sign-in page (OAuth), MCP tools, admin endpoints
  src/changes.js   The changes Claude can ask for, applied when an admin approves
  src/mail.js      SMTP for password reset emails
  src/backup.js    pg_dump / pg_restore, local + S3
  src/jobs.js      Scheduled jobs: the daily backup and tidy-ups, with a record of each run
  src/admin.js     Status and Needs attention, error log, jobs, changelog endpoints
  src/feature-checks.js The app's own checks of its features
  src/changelog.js Reads CHANGELOG.md for What's new
  src/tavvi.js     Sign in with Tavvi.app Account, change events, your other apps
  src/tavviapi.js  The one key and address for the Tavvi.app network
  src/hub.js       /api/hub, which the Network Manager calls
  src/outbox.js    Events waiting to go to the Network Manager
  src/pictures.js  The welcome page's pictures on cdn.tavvi.app
  src/settings.js  Site settings saved in the app, secrets encrypted; maintenance mode; feature flags
  src/alerts.js    Admin alerts: the bell and email
  src/knowledgebank.js  Knowledge Bank: test, feedback, remember, and whether AI is available through the hub
  src/ai.js        "Read it with AI": a receipt photo read by Claude through the hub
  src/updates.js   Talks to the updater on a Proxmox container through a shared folder
scripts/proxmox/mileage-update.sh  The updater: checks GitHub, backs up, rebuilds, rolls back, keeps versions to go back to
  src/schema.sql   Tables; applied automatically at start
client/            React PWA built with esbuild
  src/store.js     IndexedDB offline store
  src/sync.js      Two-way sync engine
  src/calc.js      Claim maths (shared by screens and PDF)
  src/pdf.js       PDF claim (pdf-lib, generated on the phone)
  src/receipts.js  Receipt photos: shrink, store offline, fetch from server
  src/csv.js       CSV export of a report's journeys and fuel
  src/import.js    CSV import of journeys
  src/search.js    Search on Journeys and Fuel
  test/            Unit tests for the maths, CSV export and import, search, and PDF
server/test/       API tests against a real server and database (run.mjs starts them)
e2e/               Browser test of the whole app (Playwright)
DOKPLOY.md         Dokploy deployment guide
scripts/proxmox/   New Proxmox LXC container restored from the Dokploy installation
HANDOVER.md        Where the project stands, for whoever (or whichever AI session) picks it up next
```

### API

| Method | Path | Who |
| --- | --- | --- |
| POST | `/api/auth/login` | anyone (rate limited) |
| GET | `/api/auth/options` | anyone |
| POST | `/api/auth/forgot`, `/api/auth/reset` | anyone (rate limited; needs SMTP) |
| GET, POST | `/welcome`, `/signup`, `/confirm`, `/unsubscribe` | anyone (pages and forms; sign-up needs SMTP) |
| POST | `/api/users/:id/approve`, `/api/users/:id/reject` | admin |
| GET, PUT | `/api/me/email-prefs` | signed in |
| GET | `/api/admin/email-auth` | admin |
| POST | `/api/auth/2fa/setup`, `/enable`, `/disable` | signed in |
| GET / PUT | `/api/auth/me` | signed in |
| POST | `/api/auth/password` | signed in |
| POST | `/api/sync` | signed in (journeys, rates, fuel, vehicles) |
| PUT / GET | `/api/files/:id` | signed in, own receipts only (photo or PDF, max 10 MB) |
| GET / POST | `/api/users` | admin |
| PATCH / DELETE | `/api/users/:id` | admin |
| GET / POST | `/api/backups` | admin |
| PUT | `/api/backups/settings` | admin |
| GET | `/api/backups/:id/download` | admin |
| DELETE | `/api/backups/:id` | admin |
| POST | `/api/backups/:id/restore` | admin |
| GET | `/api/audit` | admin |
| POST | `/api/errors` | signed in (the app reporting its own crashes) |
| GET | `/api/connector`, plus settings, requests, suggestions and connections under it | admin |
| POST | `/mcp` | Claude, after an admin has signed in on the connector's page |
| GET / POST | `/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/.well-known/oauth-*` | the connector's sign-in (OAuth 2.1 with PKCE) |

There is intentionally no sign-up endpoint.

## Troubleshooting

- **Which version am I running?** It's shown at the bottom of Settings in the app, and `GET /api/health` returns `{"ok":true,"version":"1.2.19","database":1}`. Useful when reporting an issue.
- **Can't sign in / don't know the admin password:** see [Admin tasks](#admin-tasks) above to reset it from the command line.
- **Site won't load after `docker compose up`:** check `docker compose logs app` and `docker compose logs db`. The app waits for Postgres to report healthy before starting.
- **Phone won't install the app or work offline:** this needs HTTPS — see [HTTPS (needed on phones)](#https-needed-on-phones). Plain HTTP only works for browser testing.
- **"Set POSTGRES_PASSWORD" / "Set JWT_SECRET" errors:** `.env` is missing or wasn't picked up. Confirm it's in the same directory as `docker-compose.yml` and re-run `docker compose up -d --build`.
- **Backup/restore fails with a version mismatch:** `pg_dump`/`pg_restore` in the app image must be the same major version as your Postgres server (or newer). See the `PG_CLIENT_VERSION` build argument in [DOKPLOY.md](DOKPLOY.md).
- **Still stuck:** open an issue with the relevant `docker compose logs` output (check it for secrets first).

## Feature requests

Want the app to do something it doesn't yet? [Open a feature request issue](https://github.com/christopherdally/mileage-tracker/issues/new?template=feature_request.md) describing what you're trying to do and what's getting in the way. There's no backlog of user requests yet — this is a new public project — so early requests have an outsized say in what gets built next.

Before filing one, it's worth a quick look at **[ROADMAP.md](ROADMAP.md)** in case it's already listed. Requests that gain traction (reactions, duplicates, comments) get pulled into the roadmap's "Requested by users" section so they're easy to track.

## Contributing

Issues and pull requests are welcome. For anything non-trivial, please open an issue first to discuss the change. Run `npm test` in both `client/` and `server/` before submitting (see [Tests](#tests)). See [ROADMAP.md](ROADMAP.md) for ideas that aren't built yet.

## Changelog and roadmap

- **[CHANGELOG.md](CHANGELOG.md)** — notable changes by version.
- **[ROADMAP.md](ROADMAP.md)** — planned and suggested future work, including what's been requested by users.

## License

[MIT](LICENSE)
