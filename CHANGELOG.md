# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.2.19] - 2027-01-02

### Added

- **Mileage Tracker checks its own features.** Every night, and a minute after an update, it signs in as a made-up person, saves
  a journey, a rate, a vehicle and a fuel receipt, and makes sure they arrive, stay private and can be downloaded. The made-up
  person is deleted again and nobody's data is touched. The results are in Network Manager → Checks, and Status says when a
  feature has stopped working.

### Removed

- The release checklist, with its lines to mark Pass or Fail. There is nothing to tick off any more.

## [1.2.18] - 2026-12-26

### Added

- **Ready for paid plans, and off.** The Network Manager can sell plans for Mileage Tracker and say how many journeys a month
  and how many vehicles each includes. Until it's switched on there, nobody has a limit and nothing looks different. Once it's
  on, Settings shows "Your plan", and a journey or vehicle over the plan says so before it's saved. Nothing already recorded is
  ever taken away, and one made offline stays on the phone, marked, until there's room for it. Admins have no limit.

### Try it

- Network Manager → Plans: Mileage Tracker is listed with Journeys a month and Vehicles, and is off; Settings here shows no plan.
- Network Manager → Plans: set Mileage Tracker to Testing with a free plan of 1 vehicle: your own Settings shows "Your plan", and adding a second vehicle says why it can't be added. Switch it back to Off: the plan goes after a sync.

## [1.2.17] - 2026-12-25

### Changed

- With **Tavvi.app only**, an administrator's password no longer works at `/#local`: it skipped the Tavvi.app account's
  two-step sign-in. If Tavvi.app is down, `create-admin` on the server opens that address to one administrator for 24 hours,
  or until they next sign in with Tavvi.app.

### Try it

- With Tavvi.app only, open `/#local` in a private window and sign in as an administrator: it's refused, and says to use Tavvi.app.
- Run `create-admin` for your account on the server (README, Locked out): the password works at `/#local`. Sign in with Tavvi.app afterwards, and it's refused there again.

## [1.2.16] - 2026-12-24

### Added

- **People in the Network Manager.** Network Manager → People in apps lists everyone here with their role, when they joined
  and how many journeys they have, never the journeys themselves. An admin can approve or refuse someone waiting, block or
  unblock them, download their data, and delete them after typing their email address. Each one is in the activity log
  with who asked. Settings → Users stays, and Settings → Network Manager has the link.

### Fixed

- Deleting someone on Settings → Users now also removes their saved report files and the screenshots they sent, as Delete my
  account already did.

### Try it

- Network Manager → People in apps: everyone on Settings → Users is there, with the same number of journeys.
- Block a test person there: they're signed out here and can't sign in. Unblock them: they can.
- Delete a test person there: they're gone from Settings → Users, and the Network Manager's activity log says who did it.
- Settings → Network Manager → People: it opens People in apps.

## [1.2.15] - 2026-12-23

### Changed

- **Shared admin work is done in the Network Manager.** Settings → Network Manager has a link for each: to-do and approvals,
  messages, announcements, errors, the activity log, updates, the release checklist and switches (maintenance mode and
  feature flags). The Status page keeps what needs attention, the version, how the last update went and when new ones
  install, and Scheduled jobs keeps Run now, for when the Network Manager can't be reached. The update bar opens the
  Network Manager.
- The Network Manager's activity log also gets the address each change came from.

### Fixed

- **Automatic updates no longer get stuck** on a Proxmox container. A version whose GitHub checks failed installs itself once
  the checks have been run again and passed, and Docker's build leftovers are cleared after each update, and before one when
  the disk is short of room. Kept versions and your data are never touched.

### Removed

- The app's own screens for that work: messages from people, announcements, the error log, the activity log, the release
  checklist, feature flags, maintenance mode, Claude's requests and suggestions, and the buttons to check for, install and
  go back to a version, with the server addresses only they used (about 800 lines of code). Nothing kept was deleted, and
  screenshots sent with a problem report can still be downloaded on Settings → Network Manager.

### Try it

- Settings → Network Manager: each of the eight links opens the right page there.
- Settings → Status → What needs attention: press an item about errors or things to try; it shows the link to that page in the Network Manager.
- Network Manager → Switches → Mileage Tracker: switch Import journeys off. Reload the app: Journeys has no Import button. Switch it on again.
- Network Manager → Health → Updates → Mileage Tracker → Check now: the time under On GitHub on the app's Status page changes.
- Send a problem report with a screenshot from Settings → Help and your data: the report is in the Network Manager's Messages, and the picture downloads from Settings → Network Manager.
- Network Manager → Health → Mileage Tracker, the morning after an update: free disk space is back to about what it was before the update.

## [1.2.14] - 2026-12-22

### Added

- **Sign in with Tavvi.app Account.** Site settings → Tavvi.app has the app key, a Test button (what is switched on and the
  addresses to enter in the Network Manager) and how people sign in: password here (as before), both, or Tavvi.app only.
  An existing account is linked by its confirmed email address after its password is given once, and keeps that password.
  Blocking or signing out at Tavvi.app works here too, and administrators need two-step sign-in there. With Tavvi.app
  only, an administrator can still get in with a password at the site address followed by `/#local`.
- **Your Lifespan apps** and links to your account and messages, on Settings, for people who use a Tavvi.app account. Saving
  your name here changes it there too and says so.
- **Network Manager.** With the app key set, the Network Manager reads and answers this app's messages, problem reports,
  ideas, errors, activity, approvals, jobs, backups, updates, users, switches, checklist and legal pages through
  `/api/hub`, and gets events within a minute (kept and sent again if it can't be reached).
- **Network database.** Site settings → Network database can copy the data to the app's own database on the network's server,
  move the app onto it and, for 30 days, back again, with nothing lost either way. While it runs there the Network Manager
  backs it up, before updates too. Nothing changes until an administrator presses the button.
- **Report a problem** can carry a screenshot, which admins download from Messages from people.
- **Pictures** on `/welcome` come from cdn.tavvi.app once Pictures is switched on for the app, and the page has a
  canonical link, a sharing card and structured data.
- **Claude connector:** `error_groups`, `server_log`, `notifications`, `probe` and `run_checks`, and requests to run a job, switch
  maintenance mode or resolve an error.
- **Announcements** written in the Network Manager can be changed and ended there, can start later, and *Important* ones say so.
  A dismissed one comes back only when its words change.
- **Visitors and page speed.** Status shows how often the welcome, sign-up, help, legal and app pages were opened in the last
  28 days, on phones and computers, and how fast they felt to the people using them. They are daily totals that never say who:
  no cookie, IP address or account is kept, and browsers that ask not to be tracked aren't counted. Claude can read them
  with `page_speed`. A speed check of the main pages runs with the browser tests.
- Automatic accessibility checks (WCAG 2.2 AA) of the public pages and main screens in the browser test, light and dark.

### Changed

- "Forgot your password?" has the same check that you are a person as the sign-up form, once the network is set up.
- The status page also says whether email is being sent.
- Deleting an account that has no password here needs a sign-in within the last 10 minutes instead.
- The one Tavvi.app key replaces the Knowledge Bank address and hub key, and the separate key for legal pages. The old
  settings are gone, and any saved values are deleted.

### Fixed

- The welcome page no longer jumps while its pictures load.
- Small links on Settings and the grey text on Status in dark mode met the accessibility checks only just or not at all.

### Try it

- Site settings → Tavvi.app: save the app key and press Test Tavvi.app; it names the app, what is switched on and the addresses to enter.
- Set "How people sign in" to Both, sign out, and use Sign in with Tavvi.app Account: your password is asked for once and your journeys are there.
- Settings → Tavvi.app account lists your other Lifespan apps; change your name under Your details and it says it was saved there too.
- Settings → Help and your data → Report a problem: add a screenshot and send; an admin can download it under Messages from people.
- In the Network Manager, open Mileage Tracker: the report you sent, the last backup and the scheduled jobs are there.
- Open /status while signed out: it lists signing in, saving and sending email.
- Settings → Help and your data: Download my data saves a file with your journeys.
- In the Network Manager → Announcements, post an Important one to Mileage Tracker: it shows at the top of the app. Dismiss it, then change its words there: it comes back once. End it now: it is gone after a reload.
- Site settings no longer has a Knowledge Bank section; with the Tavvi.app key saved, "Read it with AI" is still offered on a receipt.
- Network Manager → Apps → Mileage Tracker: switch on Network database. Site settings → Network database then says it answers; press Copy the data and see the rows counted.
- Press Use the network database: the app restarts in about a minute, you are still signed in and your journeys are there. Backups says the Network Manager makes them now.
- Open /welcome on your phone in a private window, then close it. Settings → Status → Visitors and page speed counts a visit to the Welcome page on a phone, and how quickly it appeared.
- Open /welcome on your phone and reload: the words under the pictures don't jump down while they load.
- Backups → Back up now, with the app on the network database: the new backup shows in Network Manager → Database → Backups.

## [1.2.13] - 2026-12-21

### Added

- Public sign-up and the public site (the Admin standard's "Public sign-up and the public site" table):
  - **Sign-up modes.** Site settings → Sign-up: closed, invite only (the default, as before), open with approval, or
    open. When people can sign up, `/signup` has the form and the sign-in screen links to it. Admins approve or reject
    people waiting under Settings → Users.
  - **Bot protection.** The sign-up and contact forms use the bank's ALTCHA (the widget from cdn.tavvi.app, the answer
    checked with the bank's `/v1/altcha/verify` and the hub key; used once Knowledge Bank is set up), plus a hidden
    field, a signed minimum fill time of 3 seconds and a limit per address. A refused form gets the same page as a good
    one, and nothing is kept.
  - **Email confirmation.** A new account can't sign in, or get a password reset email, until the link in the email is
    used (the link opens a button, so a mail scanner can't use it up). Unconfirmed sign-ups are deleted after a week.
  - **Welcome and onboarding.** A welcome email (also when an invite is accepted), and a "Getting started" guide on Log
    until the first journey is logged.
  - **Email preferences.** Settings → Help and your data → Emails. A monthly claim reminder (off unless chosen) with
    one-click unsubscribe (`/unsubscribe`, `List-Unsubscribe` and `List-Unsubscribe-Post`).
  - **Branded emails.** One template (`server/src/emails.js`) for every email: logo and colours, a plain-text part and a
    footer saying who sent it, why, and how to stop it.
  - **Email authentication.** Site settings → Email → "Check SPF, DKIM and DMARC" reads the records for the From
    address and says what is missing, with the DMARC record to start from. The hourly health check raises an alert when
    SPF, DKIM or DMARC is missing. The records themselves are published in DNS, not by the app.
  - **Security headers.** Added `Strict-Transport-Security` (a year) and `Permissions-Policy`; the security policy lets
    the bank's ALTCHA widget load.
  - **Real 404s.** An address the app doesn't have (other than `/`) shows a friendly page with status 404, not the app
    with status 200.
  - **Site footer.** Every public page ends with Lifespan Software, privacy, terms, cookies, contact, help, accessibility,
    status and the version.
  - **Landing page.** `/welcome`: what the app does, screenshots, how it works, questions and answers and a sign-up
    button. It is the one page open to search engines (`robots.txt` allows only `/welcome`).

### Changed

- Emails (password reset, invitation, replies, alerts, the test email) all use the new branded template and carry an html part as well as text.
- `robots.txt` now allows `/welcome`; the app's other addresses answer 404 instead of 200.

### Try it

- Site settings → Sign-up: choose Open, then open /signup in a private window and create an account; the confirmation email arrives and the account can't sign in until its button is used.
- With Open with approval, a confirmed sign-up shows under Settings → Users as "Waiting for approval"; Approve sends them a welcome email.
- Open /welcome while signed out: screenshots, steps, questions and a sign-up button; /no-such-page shows a friendly "Page not found".
- Settings → Help and your data → Emails: switch the monthly reminder on and off.
- Site settings → Email → Check SPF, DKIM and DMARC lists which records are missing for the From address.
- On a new account, the Log tab shows "Getting started" until the first journey is saved.

## [1.2.12] - 2026-12-20

### Added

- Help, support and legal for people using the app (the Admin standard's "Help, support and legal" table), first part:
  - Public pages that need no sign-in: `/help` (guides and a contact form), `/privacy`, `/terms`, `/cookies`,
    `/accessibility` (accessibility statement) and `/status` (whether signing in and saving work right now, any
    announcement, and a link to tavvi.app/status). They are linked from the foot of Settings.
  - Legal copy from the Network Manager: `PUT /api/hub/legal` (with the hub key, `HUB_API_KEY`) saves the published
    privacy policy, terms and cookies copy. The pages show the newest copy whose date has come, with its version and
    date, still show it when the bank is down, and an important change gives everyone a notice once. Until some is
    published the pages show built-in text.
  - Settings → Help and your data: contact us, Report a problem (sends the page, version and the id of any error you had
    in the last 10 minutes), Suggest an idea (with "Me too" on ideas already sent), Download my data (a JSON file) and
    Delete my account (password and typing DELETE; the only administrator can't). A link to tavvi.app → Messages.
  - Admins: that screen also lists messages, problems and ideas (reply by email, close) and writes announcements, a
    banner everyone sees until they dismiss it or it ends.

### Changed

- The foot of Settings no longer names a person or links to GitHub: it reads © LifespanSoftware.

### Try it

- Open /help without signing in, send a message with the form, then see it under Settings → Help and your data (as an admin).
- Settings → Help and your data → Report a problem, then Suggest an idea; as another person, press Me too on the idea.
- Add an announcement as an admin: the banner shows on every screen and on /status; × hides it.
- Settings → Help and your data → Download my data saves a JSON file with your journeys and fuel.
- Open /privacy, /terms, /cookies, /accessibility and /status while signed out; each shows with the links in its footer.

## [1.2.11] - 2026-12-19

### Added

- Currency. Settings → Site settings → Currency sets the currency for the whole
  site: pound sterling (the default), euro, US, Canadian, Australian or New
  Zealand dollar, or Swiss franc. Amounts, rates ("cents per mile" instead of
  "pence per mile"), the fuel form, the PDF report and the CSV exports all
  follow it. Existing amounts are not converted. Distances stay in miles, and
  dates keep their British format.

### Try it

- Settings → Site settings → Currency: choose Euro and save. Rates, Fuel and
  Report show € and "cents per mile".
- Download a report PDF with Euro chosen: the amounts use € and the rates
  column is headed "Cents per mile". Choose Pound sterling again to go back.

## [1.2.10] - 2026-12-18

### Added

- An optional email address for each account. Administrators can set it
  under Settings → Users (Add user or Edit) for anyone whose username isn't
  an email address. "Forgot your password?" now emails the reset link to it,
  so those accounts no longer need an administrator to reset the password.
  The reply to the sign-in screen is the same whether or not an address is
  saved. Accounts whose username is an email address work as before.
- Passkeys. With two-step sign-in on, Settings → Two-step sign-in has "Add a
  passkey". At sign-in, after the password, "Use your passkey" asks for a
  fingerprint, face or screen lock instead of a six-digit code. Passkeys
  can't be used on a look-alike site, and the code still works as a
  fallback. Removing one needs your password; turning two-step sign-in off
  (yourself, or an administrator for you) removes them too. Adding and
  removing are in the activity log.

### Try it

- Settings → Users → Edit someone with a plain username: add an email
  address, save, then use "Forgot your password?" with their username. The
  reset link arrives at that address.
- Clear the email address and ask again: no email is sent, and the sign-in
  screen gives the same reply.
- Enter something that isn't an email address: it is refused.
- In Settings, with two-step sign-in on, tap Add a passkey and confirm on
  your phone or computer: it appears in the list with today's date.
- Sign out and sign in again: after your password, Use your passkey signs
  you in without a code.
- Remove the passkey (it asks for your password): sign-in asks for a code
  again.

## [1.2.9] - 2026-12-17

### Added

- When a newer version is waiting, administrators see a bright bar at the
  top of every screen: "Update available: 1.2.10 (you have 1.2.9)", the
  first line of what's new in it, Update now (or How to update, on an
  installation that can't update itself), See what's new (the changelog on
  GitHub) and a × that hides it until the version after that one. Settings
  in the tab bar gets a yellow dot while it waits. Nobody else sees either.
- The update status (`GET /api/admin/updates`, and the connector's
  `app_status`) includes `whatsNew`, read from the new version's changelog.
- Mileage Tracker is kept out of search engines: it has no public pages.
  Every page carries `<meta name="robots" content="noindex, nofollow">`,
  every answer from the server has an `X-Robots-Tag: noindex, nofollow`
  header, and `/robots.txt` says `Disallow: /` for every crawler.

### Try it

- With a newer version waiting (the Status page's Updates panel says so),
  open Log, Journeys and Settings as an admin: the yellow bar shows on each
  with both versions and a line of what's new, and Settings has a yellow dot.
- Press Update now on the bar: the Status page opens and asks "Update to
  version …?"; press Cancel and nothing is installed.
- Press × on the bar: it and the dot go, and stay gone after reloading the
  app, until a newer version than that one comes out.
- Look at the bar on a phone, in light and in dark mode, then sign in as
  someone who isn't an admin: they see no bar and no dot.
- Open `/robots.txt` on the live site: it shows `User-agent: *` and
  `Disallow: /`.
- View the source of the sign-in page (and of the Claude connector's sign-in
  page): it has `<meta name="robots" content="noindex, nofollow">`, and the
  browser's network tab shows `X-Robots-Tag: noindex, nofollow` on it.

## [1.2.8] - 2026-12-11

### Fixed

- Updating to 1.2.7 failed at the build with "postgresql16-client (no such
  package)". The image was built on `node:22-alpine`, which has moved to a
  newer Alpine release that no longer has the PostgreSQL 16 client. The
  image now uses `node:22-alpine3.22`, which has the clients for PostgreSQL
  16 and 17, so a new Alpine release can't break the build again.
- Continuous integration now builds the Docker image, so a build that would
  fail on the server fails there first.

### Try it

- Let the automatic update install 1.2.8 (or press Update now on the Status
  page) and check the Status page says the update succeeded.
- Run a backup from the Backups screen and check it succeeds.

## [1.2.7] - 2026-12-10

### Changed

- Going back to a kept version now holds automatic updates until an admin
  resumes them, even when a newer version comes out. Before, they only left
  the version you went back from alone. The Status page says who went back,
  from which version and when, with a "Resume automatic updates" button,
  and Needs attention shows the hold. Installing a version by hand, or
  switching forward to the newest one, also ends the hold. On the
  container, `mileage-update resume` does the same.
- A kept version that can't read the database as it is now (because a newer
  version changed it) can't be gone back to: the Status page says so
  instead of offering the button, and the app and the updater both refuse
  it. `/api/health` now also reports the database's format.

### Added

- Claude can ask to go back to a kept version (`request_rollback` in the
  Claude connector). Like `request_update`, nothing happens until an admin
  approves it in Settings, Claude connector.
- The connector's `app_status` shows the whole update state: what is
  running and available, what the updater is doing and at which step,
  whether automatic updates are held, what an automatic update is waiting
  for, GitHub's checks, the last update, and which kept versions can be
  gone back to.

### Try it

- Settings, Status, Updates: Go back to this version on an older kept version: afterwards the panel says automatic updates are held, with a Resume automatic updates button
- Needs attention says "Automatic updates are held since going back to …"
- Press Resume automatic updates: the hold notice goes and the activity log says "Resumed automatic updates"
- Ask Claude to go back to a kept version: the request waits under Settings, Claude connector until you approve it
- Ask Claude for the app's status: it says what version is running, what's available and whether automatic updates are held

## [1.2.6] - 2026-12-09

### Changed

- The receipt scanner reads much more of a fuel receipt. Before reading, it
  finds the receipt in the photo and crops away the table around it, evens
  out shadows and uneven light, turns it black and white, straightens it if
  it was photographed at an angle, and enlarges small print. It reads the
  original photo rather than the smaller copy kept for the receipt, and
  reads it up to three ways, stopping as soon as it has everything.
- It understands more receipt layouts: "Volume", "Qty" and "Litres" before
  or after the number, prices per litre as pence or pounds ("149.9p/L",
  "£1.429/L", "PPL"), dates like "12-Oct-2026" and "02NOV26", the amount on
  the line after TOTAL, and common misreadings such as O for 0.
- It checks the numbers against each other: litres times the price per
  litre should match the money paid for fuel. A misread litres figure is
  worked out again, and a total that includes a shop item is still found.
  When the receipt shows no litres, they are worked out from the amount and
  the price per litre.
- The review sheet says what the scanner did to the photo, explains any
  figure it worked out, and marks the ones it couldn't read.
- When and how updates install is now changed on the Status page, with
  Change in the Updates panel, instead of on Site settings. It asks plainly
  how new versions should install (by themselves at a quiet time, tell me,
  or don't check), with time pickers for the quiet time and the branch
  tucked under Advanced. A change shows in the panel straight away.

### Added

- Updates on Docker and Dokploy. Without the updater, the Updates panel on
  the Status page no longer shows buttons that can't work. It shows the
  version running and the newest on GitHub (checked every six hours, or with
  Check now), how the app is installed, and the steps to update it that way:
  press Deploy in Dokploy, or run `git pull` and `docker compose up -d
  --build`, with a Copy button. The bell and Needs attention say when a new
  version is out.

- Knowledge Bank. Settings, Site settings has a Knowledge Bank section for
  the bank's address and this app's hub key, with a Test button. When set,
  the bank is told when an admin approves or rejects something Claude asked
  for or marks a suggestion added, and the Claude connector has a
  `remember` tool for lasting lessons. Needs attention says when the bank
  stops answering.
- Read it with AI. When the Knowledge Bank has Claude ready, the receipt
  review sheet has a "Read it with AI" button: the photo is sent through the
  bank to Claude, which reads the date, amount, litres and retailer. What it
  reads is marked "Read by AI". The photo leaves the phone only when the
  button is pressed. It can be switched off with the "Read receipts with AI"
  feature.

### Try it

- Fuel, Scan receipt with a photo of a fuel receipt taken at a slight angle on a table: the date, amount, litres and retailer are filled in
- The review sheet says "Before reading it, the scanner found the receipt in the photo"
- A field the scanner couldn't read says "Couldn't read this"
- Settings, Status, Updates: Change, set the quiet time, Save: the panel shows the new times at once
- Site settings no longer has the update settings, only a link to Status
- On a Docker or Dokploy install, Settings, Status, Updates shows the newest version on GitHub and the steps to update, with no Update button
- Settings, Site settings, Knowledge Bank: enter the address and hub key, then Test the Knowledge Bank: it names this app and says whether AI is available
- Fuel, Scan receipt, then Read it with AI on the review sheet: the fields are marked "Read by AI"
- Reject a change Claude asked for: the Knowledge Bank shows the feedback
- Settings, Features: switch "Read receipts with AI" off: the button no longer shows

## [1.2.5] - 2026-12-02

### Added

- Automatic updates wait for a safe moment. They install only inside a
  window (Site settings, Updates: "Install from" and the new "Until",
  03:30 to 05:30 unless changed; it can run past midnight), and only when
  nothing is running (a backup, restore or scheduled job), nobody has changed
  anything for 15 minutes, maintenance mode is off, the last backup worked,
  there's room on the disk to build, and GitHub's checks passed on the new
  version. Until the window closes the updater tries again every two minutes.
  A version whose checks failed never installs by itself, but can still be
  installed by hand.
- The Status page shows the window, what an automatic update is waiting for,
  and the checks right now. "Needs attention" says why a new version hasn't
  installed itself yet.
- On the container, `mileage-update safe` says whether now is a safe moment,
  and why not.

### Changed

- Update now and Go back to this version wait until a backup, restore or
  scheduled job running at the time has finished.
- An automatic update that fails isn't tried again for that version; before,
  it was tried again the next night.

### Try it

- Site settings, Updates has "Install from" and "Until"
- On Settings, Status, the Updates panel shows "Waits for a safe moment" with the window and a tick for nothing running
- Change a journey, then open Status: it says someone changed something and it waits 15 minutes
- Press Update now while Settings, Scheduled jobs is running the backup: it says to try again when the backup has finished

## [1.2.4] - 2026-12-01

### Added

- Go back to an earlier version: the Status page lists the versions kept on
  the container (the last three installed as well as the one running), each
  with **Go back to this version** (or **Switch to this version** for a newer
  one). Only the app changes; journeys, fuel, receipts and settings stay as
  they are, after a backup of the database. Automatic updates then leave the
  version you went back from alone until a newer one comes out. On the
  container: `mileage-update versions` and `mileage-update goback <tag>`.
- Updates show how they're going: each step as it happens (getting the new
  version, backing up the database, building, restarting, checking it
  started) with a progress bar and the time taken, "Restarting…" while the
  app is down, then the page reloads itself onto the new version and says
  clearly whether it worked, with the update log when it didn't. An update
  started elsewhere (another admin, Claude, the night-time update) is
  followed the same way by anyone on the Status page.

### Changed

- Automatic updates are on by default: new versions install themselves at
  the set time (03:30 unless changed). Site settings can still set updates to
  only tell you, or turn them off. An installation that never chose switches
  to automatic.
- The updater answers the app straight away (a systemd path unit starts it
  when the app asks) instead of within two minutes. It adds the unit to
  itself after its next update.

### Try it

- On Settings, Status, the Updates panel lists "Versions kept on this server" (after the first update with this version of the updater)
- Press **Go back to this version** on an older version: the steps show, the page says "Restarting…", reloads, and says "Now running" that version
- Your journeys and fuel are all still there after going back
- **Switch to this version** goes forward to the newest again
- **Update to** a new version shows each step, reloads itself and ends with "Updated to version …"
- Site settings, Updates shows "Install new versions by themselves at the set time (default)"

## [1.2.3] - 2026-11-30

### Added

- Search on Journeys and Fuel. It finds entries with every word typed in
  their description, vehicle, date (as shown, "november", "2026-11-05" or
  "05/11/2026"), miles, odometer readings, amount or litres, across all
  months, and shows how many match and their total.
- Keyboard shortcuts: Ctrl+S (⌘S on a Mac) saves what you're working on, as
  its Save button would, instead of the browser saving the page. `/`, Ctrl+K
  or Ctrl+F goes to the search box on Journeys and Fuel; Esc clears it.
- Status page (Settings, Status) for admins. It starts with what needs
  attention: unresolved errors, a failed or overdue backup, a failed job, a
  nearly full disk, changes from Claude waiting for approval, and the release
  checklist. Then the version, uptime, database and disk. Settings shows how
  many things need attention next to the link.
- Error log screen (Settings, Error log): errors grouped with how often they
  happened, first and last seen, what was happening and the stack. Resolve
  one when it's dealt with; it comes back if it happens again.
- Scheduled jobs screen (Settings, Scheduled jobs): the daily backup and the
  two tidy-ups, with their schedule, next run, last result and recent runs,
  and Run now. The Claude connector can read them with `scheduled_jobs`.
- What's new: the changelog in the app, opened from the version number at the
  bottom of Settings. It is read from the same place as the version.
- Release checklist (Settings, Release checklist): the "Try it" lines under
  each version in this changelog, each marked Pass or Fail with a note. The
  Claude connector reads them with `checklist` and records its own checks
  with `save_check`, shown beside the person's mark without replacing it.

- Site settings (Settings, Site settings) for admins: the site address,
  email with Send test email, where and when backups go and the S3 settings
  with Test S3, and maintenance mode. Saved values replace the environment
  variables of the same name without a restart; Clear goes back to them.
  Passwords and keys are stored encrypted (AES-256-GCM, keyed by the new
  optional `SETTINGS_KEY`, else `JWT_SECRET`) and never shown again.
- Maintenance mode: only admins can sign in and use the server, everyone else
  sees the message you write. The app keeps working on their devices and
  syncs once it's off.
- Updates for a Proxmox container made by the script: the updater
  (`scripts/proxmox/mileage-update.sh`) runs on the container, checks GitHub,
  and the Status page shows the running and newest versions with Check now
  and Update now. On Site settings choose to be told about new versions or to
  have them installed at a set time. Each update backs up the database first
  and goes back by itself if the new version doesn't start. The Proxmox script
  installs it, and `--add-updater <container>` adds it to an existing one.
  The Claude connector can ask for an update (`request_update`).
- Admin alerts: a bell on Settings, and email to the addresses under "Send
  alerts to", for new or returning errors, a nearly full disk, an overdue
  backup, unreadable saved keys and new versions. An hourly health check job
  looks for the disk, backup and key problems. Connector tool `alerts`.
- An SMB share (Windows, a NAS, Samba) as a place for backups, set on Site
  settings with Test SMB. "Back up to" takes any mix of the server folder,
  S3 and SMB. The Docker image now includes `smbclient`.
- Invite by email (Settings, Users): the person gets a link to choose their
  own password, valid for 7 days, and can be sent a new one.
- Feature flags (Settings, Feature flags): switch off reading receipts,
  importing journeys, the report archive, "Forgot your password?" and invites
  for everyone, and back on. The connector can ask for a change
  (`request_feature_flag`).
- Signed-in devices (Settings, Signed-in devices): where you're signed in,
  with Sign out for one device or all the others. Sign out now ends the
  session on the server too.
- Deploy keys for the updater: on a private repository it can read GitHub
  with a read-only SSH deploy key made on the container, instead of a
  personal token. `mileage-update deploy-key` makes the key, shows it to add
  under the repository's Settings, Deploy keys, checks it works and then
  removes the old token. The Proxmox script offers a deploy key when only
  the updater needs GitHub (`--deploy-key`). The Status page shows how the
  updater signs in to GitHub and the key to copy.

### Changed

- "Folder in the bucket" for S3 always ends in `/`. Typed without it (say
  `mileage-tracker`), backups were saved at the top of the bucket with the
  folder name stuck to the front of the file name. The Backups screen now
  shows where each S3 backup was saved.
- `--add-updater` failed at its last step on some containers, because
  `pct exec` didn't find `mileage-update` by name. It now uses the full path,
  and the updater's install stops with a message if it can't put itself in
  place instead of carrying on.
- The Proxmox script no longer copies the S3 bucket and keys, site address or
  maintenance mode saved on Site settings, clears the copied backup history,
  and carries `SETTINGS_KEY` over so saved email passwords still work.
- Downloading or restoring a backup whose file has gone (from the backup
  folder or the S3 bucket) now says so plainly instead of showing the storage
  service's "Access Denied.", and is no longer logged as a server error.
- Job runs, checklist marks, site settings and signed-in devices are kept as
  they are when a backup is restored, like the backup history and activity
  log.

### Try it

- On Journeys, type `/` and part of a journey's description: only matching
  journeys show, with their count and miles. Esc clears the search.
- Open a journey, change its description and press Ctrl+S (⌘S on a Mac): it
  saves and the sheet closes, without the browser's Save page window.
- Settings shows how many things need attention next to Status, and the
  Status page lists them with a link to each.
- On the Error log, resolve an error: it moves to Resolved and the Status
  page count goes down.
- On Scheduled jobs, press Run now on "Tidy receipt photos": the run appears
  with its result and time.
- Tap the version number at the bottom of Settings: What's new lists this
  release.
- On Site settings, press Send test email: the email arrives.
- Turn on maintenance mode with a message: a yellow bar reminds you it's on,
  and someone who isn't an admin sees the message when signing in. Turn it
  off again.
- Sign in on a second device, then under Settings, Signed-in devices, press
  Sign out all other devices: the other device has to sign in again.
- Invite someone by email from Settings, Users: the email arrives, and its
  link lets them choose a password and sign in.
- On Feature flags, switch off Import journeys: the Import button goes from
  Journeys. Switch it back on.
- Set "Send alerts to" on Site settings, then check the bell on Settings
  after the next error: it shows a count and the email arrives.
- On Status, Updates shows the running version and the newest on GitHub;
  Check now updates "checked" within two minutes.
- On the container, run `mileage-update deploy-key`, add the key it shows to
  the repository's Deploy keys and press Enter: it says the key works, and
  Status shows GitHub access as "Deploy key (read-only)".

## [1.2.2] - 2026-11-29

### Added

- `scripts/proxmox/mileage-lxc-from-dokploy.sh`: run on a Proxmox host to make
  a new LXC container running Mileage Tracker from the Dokploy installation.
  It signs in to the Dokploy server over SSH as an ordinary user, using sudo
  with that user's password, takes a fresh backup (or copies an existing one),
  copies the live app image, and restores both into a Debian container with
  Docker. The Dokploy installation is only read from. S3 settings are not
  copied, so the copy can't delete the live installation's backups.
  It asks its questions in dialogs, lists the backups to choose from by date,
  shows each step with a spinner, and ends with a summary of what was
  restored. It can build the app from a private GitHub repository with a
  token, which it checks first and doesn't leave in the container.
  `DOKPLOY.md` shows how to download the script itself with a token.

## [1.2.1] - 2026-11-24

### Added

- `HANDOVER.md`: where the project stands, how to run the tests, known gaps,
  and what to update when the repository moves to an organisation.
  `CLAUDE.md` points new Claude sessions at it and at `ai_rules.md`.

## [1.2.0] - 2026-11-23

### Added

- "Backups to keep" on the Backups screen. An admin sets how many backups are
  kept in each place (1 to 365); the oldest beyond that are deleted after each
  backup, and straight away when the number is lowered. `BACKUP_KEEP` is now
  only the starting value. The change is recorded in the activity log and is
  not undone by restoring an older backup.

- Claude connector (Settings → Claude connector). The app is now an MCP
  server at `/mcp` that Claude connects to by an administrator signing in on a
  web page (OAuth 2.1 with PKCE), with no token to paste. Claude can read the
  app's status, errors, activity log, backups and list of users, never
  anyone's journeys, fuel or receipts. It can ask for a backup, a different
  number of backups to keep, an account to be blocked or unblocked, or an
  error to be marked resolved; each request waits for an administrator to
  approve it in the app. It can also leave suggestions and feedback, which
  are listed in the app for adding to `ROADMAP.md`.
- An error log, read through the connector: failures on the server, in
  scheduled backups and email, and crashes in the app on people's devices.
- Delete on each entry in the backup history. It deletes the backup's file
  and removes the entry. If the file can't be deleted, for example because
  the S3 bucket or backup folder has changed since, the entry is still
  removed and the message says the file was left behind. Failed and
  "restored" entries can be cleared the same way.

### Fixed

- "Backups to keep" now also applies to the backup history. Entries beyond
  the newest ones are deleted with their files wherever they were stored, so
  backups made under an earlier S3 bucket or prefix, and entries whose file
  had already gone, no longer pile up. This happens after the next backup.
- A failed clean-up of old backups no longer marks the new backup as failed;
  it is recorded in the error log instead.
- Backups that had been deleted to make room still showed in the history with
  Download and Restore buttons that failed. They now leave the list.
- With a low number of backups to keep, the safety backup taken before a
  restore could delete the backup being restored.

## [1.1.0] - 2026-11-12

### Added

- Import journeys from a CSV file (Journeys → Import), for anyone moving over
  from a spreadsheet. It needs a Date column and Miles (or start and end
  odometer readings); Journey and Vehicle columns are used if present, dates
  are read day-first, and a file from the app's own CSV export works as it
  is. It shows what will be added and which rows can't be before anything is
  saved, and leaves out journeys that are already logged.
- Multiple vehicles per user. Settings has a list of vehicles; with two or
  more, journeys and fuel entries get a Vehicle picker (defaulting to the one
  used last), the start reading carries on from that vehicle's last journey,
  and a report can cover all vehicles or one. A PDF that mixes vehicles says
  which was used for each entry and adds a miles-by-vehicle table. The old
  single free-text vehicle becomes each user's first vehicle and their
  existing entries are attached to it the first time the server starts.
- CSV export of the journeys and fuel behind a report, from the Report tab.
- Two-step sign-in. Anyone can turn it on in Settings with an authenticator
  app; signing in then needs a 6-digit code or one of ten one-off recovery
  codes. Admins can turn it off for someone who has lost both, and
  `create-admin` does the same for a locked-out admin.
- "Forgot your password?" on the sign-in screen, which emails a link that
  works once for an hour. Needs `APP_URL` and `SMTP_HOST` to be set and is
  hidden otherwise; it covers accounts whose username is an email address.
- Activity log for admins (Settings → Activity log): user creation, changes
  and deletion, backups made, downloaded and restored, and password and
  two-step changes, with who, when and from which address. Kept for two
  years and preserved across a restore.
- Continuous integration (GitHub Actions): client unit tests and build, API
  tests against PostgreSQL, and a browser test of the whole app including the
  receipt scanner. `npm test` now works in `server/`, and `e2e/` holds the
  browser test.

### Changed

- Admins set a vehicle only when creating a user; after that each person
  manages their own vehicles in Settings.
- Sign-in attempt limits are counted in the database instead of in memory, so
  they survive a restart and hold across more than one server. Wrong
  two-step codes and password reset requests have their own limits.
- The server now depends on `nodemailer` (for reset emails) as well as `pg`.
- Restoring a backup re-applies the schema, so a backup taken by an older
  version works straight away.

### Fixed

- On the Fuel tab, closing the scan review or a receipt preview also closed
  the fuel form underneath and discarded what had been entered.

- Receipt scanning never started: the scanner library was imported in a way
  the bundle didn't support, and its worker, WASM core and language data were
  fetched from a CDN that the app's Content-Security-Policy blocks. The
  scanner is now bundled and served by the app itself.
- Litres are now read from lines that also carry a unit price, such as
  `42.31 LITRES @ 139.9 P/L`.

## [1.0.0] - 2026-10-16

First tagged release.

### Added

- Installable, offline-first PWA for logging business mileage, with two-way
  sync across devices through a self-hosted PostgreSQL database.
- Daily journey entry by odometer readings or by miles, with per-journey rate
  overrides.
- Pence-per-mile rates with start/end dates, supporting rate changes over
  time.
- PDF claim generation for any date range, showing the full workings (rate
  periods, every journey, totals, signature lines).
- Fuel log with receipt photos/PDFs, shrunk and stored offline, compared
  against the mileage claim.
- Admin-managed accounts (no public sign-up): create, disable, delete users
  and reset passwords.
- Database backups (`pg_dump`) to local disk, S3-compatible storage, or both,
  on a daily schedule, with one-click restore from the admin screen.
- Separate monthly cutoffs for fuel and mileage reporting
  (`105e2ad`, `7137dc3`).
- 24-month journey history and OCR-based fuel receipt scanning
  (`233be54`).
- Personal report archive: upload and keep past monthly claim PDFs,
  optionally backed by S3 (`3bf5530`).
- Dokploy deployment guide, Docker Compose setup, and optional Caddy-managed
  HTTPS profile for installing the PWA on phones.
- The running app version is now shown at the bottom of Settings, and
  returned by `GET /api/health` (`{"ok":true,"version":"1.0.0"}`), so it's
  easy to tell which release is deployed.
- Screenshots of the Log, Journeys, Fuel, Rates, Report and Settings screens
  in the README.
- `package.json`, `CHANGELOG.md` and `ROADMAP.md` at the project root.
- A feature request issue template (`.github/ISSUE_TEMPLATE/feature_request.md`),
  a "Feature requests" section in the README, and a "Requested by users"
  section in `ROADMAP.md` to track what people actually ask for.
- A copyright notice in Settings, linking to lifespansoftware.com and the
  GitHub repository.

### Changed

- Documentation overhaul for public release: expanded README (getting-started
  overview, environment variable reference, troubleshooting, contributing,
  license), `.env.example`, `.gitignore`, and an MIT `LICENSE`.
- Replaced the hardcoded personal default admin login (`cdallywales@gmail.com`)
  with a generic `admin@example.com` placeholder in server code, Dokploy
  config/docs, and tests.

### Fixed

- `docker-compose.yml` published the app on host port `3001` but mapped it to
  container port `3001`, while the app actually listens on `3000`; the quick
  start now works out of the box (`3000:3000`).

[Unreleased]: https://github.com/christopherdally/mileage-tracker/compare/v1.2.8...HEAD
[1.2.8]: https://github.com/christopherdally/mileage-tracker/compare/v1.2.7...v1.2.8
[1.2.7]: https://github.com/christopherdally/mileage-tracker/compare/v1.2.6...v1.2.7
[1.2.6]: https://github.com/christopherdally/mileage-tracker/compare/v1.2.5...v1.2.6
[1.2.5]: https://github.com/christopherdally/mileage-tracker/compare/v1.2.4...v1.2.5
[1.2.4]: https://github.com/christopherdally/mileage-tracker/compare/v1.2.3...v1.2.4
[1.2.3]: https://github.com/christopherdally/mileage-tracker/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/christopherdally/mileage-tracker/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/christopherdally/mileage-tracker/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/christopherdally/mileage-tracker/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/christopherdally/mileage-tracker/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/christopherdally/mileage-tracker/releases/tag/v1.0.0
