# Deploying on Dokploy

Two ways to run it. **Option A is simplest**: Dokploy builds the app and runs its own Postgres alongside it.

Either way, push this folder to a Git repository Dokploy can read (GitHub, GitLab, Gitea or Bitbucket). The repository itself contains no secrets — all credentials (database password, JWT secret, admin password, S3 keys) are set as environment variables in Dokploy, not committed — so a public repository is fine; a private one works too if you'd rather.

## Option A — Compose (app + database together)

1. In your Dokploy project choose **Create Service → Compose**.
2. **General**: connect your repository and branch. Set **Compose Path** to `./docker-compose.dokploy.yml`.
3. **Environment**: paste the variables below (with your own values) and save.
4. **Domains**: add a domain. Service `app`, container port `3000`, path `/`, HTTPS on with Let's Encrypt.
   Point an A record for that domain at your Dokploy server first.
5. Click **Deploy**. The first build takes a few minutes.
6. Open `https://<your-domain>`, sign in, and choose your own password when asked.

```env
# Letters and numbers only. Generate: openssl rand -hex 24
POSTGRES_PASSWORD=
# 32+ random characters. Generate: openssl rand -base64 48
JWT_SECRET=
# Optional: encrypts the passwords and keys saved on Settings, Site settings. Without it they are encrypted
# with JWT_SECRET. If whichever is used changes, those saved values have to be entered again.
# SETTINGS_KEY=
# First account, created on the very first start only. You'll be asked to change the password at first sign-in.
ADMIN_USERNAME=admin@example.com
ADMIN_PASSWORD=
TZ=Europe/London

# Everything from here down can instead be set by an admin in the app (Settings, Site settings), which
# wins over these, stores passwords and keys encrypted, and has Send test email and Test S3 buttons.
# Your site's address. Used by the Claude connector (Settings → Claude connector) and in reset emails.
# APP_URL=https://mileage.example.com
# Optional: "Forgot your password?" emails. Needs APP_URL and a mail server.
# SMTP_HOST=
# SMTP_PORT=587
# SMTP_USER=
# SMTP_PASS=
# SMTP_FROM=Mileage Tracker <mileage@example.com>
# Optional: this app's key from the Network Manager (sign-in, messages, feedback, and AI for "Read it with AI" on a receipt).
# TAVVI_APP_KEY=

# Backups: local (Docker volume on the server), s3, or both
BACKUP_TARGET=local
BACKUP_TIME=02:00
BACKUP_KEEP=30
# S3_BUCKET=
# S3_REGION=eu-west-2
# AWS_ACCESS_KEY_ID=
# AWS_SECRET_ACCESS_KEY=
# S3_ENDPOINT=            # for Backblaze B2, R2, MinIO…
# S3_FORCE_PATH_STYLE=false
```

Data lives in two Docker volumes, `pgdata` (database, including receipt photos) and `backups`. Redeploys keep them.

## Option B — Application (Dockerfile) + a Dokploy Postgres database

Use this if you'd rather manage the database as a separate Dokploy service.

1. **Create Service → Database → PostgreSQL**. Note its **Internal Connection URL** and the Postgres version (the image tag, e.g. `postgres:16`).
2. **Create Service → Application**. Connect the repository.
   - **Build Type**: Dockerfile. Dockerfile path `Dockerfile`, build context `.`
   - **Build arguments** (only if your database isn't Postgres 16): `PG_CLIENT_VERSION=17` to match it, so backups work.
3. **Environment**:
   ```env
   DATABASE_URL=<the Internal Connection URL from step 1>
   JWT_SECRET=
   ADMIN_USERNAME=admin@example.com
   ADMIN_PASSWORD=
   TRUST_PROXY=true
   TZ=Europe/London
   BACKUP_TARGET=local
   INSTALL_KIND=dokploy
   ```
   `INSTALL_KIND=dokploy` tells the Status page to say "press Deploy in Dokploy" when there's a new version.
4. **Advanced → Volumes**: add a volume mount, name `mileage-backups`, mount path `/backups` (otherwise local backups are lost on redeploy).
5. **Domains**: add your domain with container port `3000`, HTTPS on.
6. **Deploy**.

## After deploying

- **Install on your phone**: open the site in Safari (iPhone) or Chrome (Android) and use **Add to Home Screen**.
- **Updates**: Settings, Status, Updates shows the version running and the newest one on GitHub (checked every six hours, or with Check now; a private repository can't be checked from the app). To update, open the app in Dokploy and press **Deploy**: it fetches the newest code and rebuilds, keeping the data. Take a backup first (Settings, Backups, Back up now). With **Auto Deploy** on in Dokploy, every push to the branch deploys by itself instead.
- **Health check**: `https://<your-domain>/api/health` returns `{"ok":true}`.
- **Locked out**: in Dokploy open the app container's terminal and run
  `npm run create-admin -- admin@example.com 'a-new-password'`
  (this also turns off two-step sign-in for that account; with Tavvi.app only, sign in at `/#local` within 24 hours)
- **Updates**: push to the branch and redeploy (or turn on auto-deploy). Phones show "A new version is ready" and reload when tapped.
- `ADMIN_PASSWORD` is only used when the database has no users. After first sign-in it's no longer needed and can be removed from the environment.


## A copy on Proxmox, from the Dokploy installation

`scripts/proxmox/mileage-lxc-from-dokploy.sh` makes a new LXC container on a Proxmox host with everything from the Dokploy installation: users, journeys, fuel, receipts and settings. Use it to move off Dokploy, or for a test copy with real data.

Run it as root on the Proxmox host. It connects to the Dokploy server over SSH as an ordinary user and runs `docker` there with sudo, asking for that user's sudo password once (a user in the `docker` group needs none). SSH itself can use a key or a password.

**Get the script.** From a public repository:

```bash
curl -fsSLO https://raw.githubusercontent.com/LifespanSoftware/mileage-tracker/main/scripts/proxmox/mileage-lxc-from-dokploy.sh
```

From a private repository, with a GitHub token. Make a fine-grained token (GitHub → Settings → Developer settings → Personal access tokens) with access to this repository and **Contents: Read-only**. The first line reads it without showing it or saving it in your shell history:

```bash
read -rsp "GitHub token: " GITHUB_TOKEN; echo; export GITHUB_TOKEN
```

```bash
curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github.raw" -o mileage-lxc-from-dokploy.sh "https://api.github.com/repos/LifespanSoftware/mileage-tracker/contents/scripts/proxmox/mileage-lxc-from-dokploy.sh?ref=main"
```

**Run it:**

```bash
bash mileage-lxc-from-dokploy.sh
```

It asks its questions in dialogs: the Dokploy address and user, the sudo password, which data to start with (a fresh backup of the live database, or one of the backups listed by date), where the app comes from, and the container's settings ("Use these settings", or "Change them" for the ID, storage, bridge, IP, size and port). It shows a summary and creates nothing until you say yes. Then it works through six numbered steps with a spinner on each, and ends with the address and how many users, journeys and fuel purchases were restored. If a step fails, it shows the end of its log.

By default the container gets a copy of the Docker image running on Dokploy, so it runs the same version and needs nothing from GitHub. Choose "Build it from the GitHub repository" to build from a branch instead. For a private repository it uses the `GITHUB_TOKEN` from above, or asks for one, and checks the token can read the repository before creating anything. The token is only used to download the code and is not left in the container.

Everything can also be given on the command line (`--help` lists the options), and `-y` runs without questions, with `SUDO_PASSWORD` and `GITHUB_TOKEN` in the environment. `--plain` asks in the terminal instead of dialogs.

**Updates.** The script asks whether to install the updater (`scripts/proxmox/mileage-update.sh`, recommended). It runs on the container itself, outside Docker, every two minutes and as soon as the app asks. It checks GitHub every six hours, answers Check now, Update now and Go back to this version on the app's Status page, and installs new versions itself at a safe moment in a nightly window: nothing running, nobody changing anything, the last backup worked, room on the disk and GitHub's checks passed (on by default; Site settings can set it to only tell you, or off). The last few versions are kept on the container to go back to. Each update backs up the database to `/opt/mileage-tracker/pre-update`, rebuilds and restarts the app, and goes back to the previous version by itself if the new one doesn't start. For a private repository the script offers a **deploy key** (recommended): an SSH key made on the container, added to the repository under Settings → Deploy keys with write access left off. It can only read this one repository and isn't tied to your GitHub account, unlike a token. The script shows the key, waits while you add it, and checks it works. The key stays on the container in `/etc/mileage-update/deploy_key`, readable by root only, and the container needs outgoing SSH (port 22) to github.com. A token still works too; the updater keeps it in `/etc/mileage-update/token`.

To switch a container that uses a token over to a deploy key, run this on the Proxmox host and follow what it says; once the key works it removes the token, which you can then delete on GitHub:

```bash
pct exec <container id> -- /usr/local/bin/mileage-update deploy-key
```

To add the updater to a container made before it existed:

```bash
bash mileage-lxc-from-dokploy.sh --add-updater <container id>
```

Then, once, install the newest version (from then on the Status page does it):

```bash
pct exec <container id> -- /usr/local/bin/mileage-update update
```

- Nothing on the Dokploy server is stopped or changed.
- `JWT_SECRET` (and `SETTINGS_KEY`, if set), `TZ` and the mail settings are copied, so everyone stays signed in and email passwords saved on Site settings still work. S3 is not: neither the environment variables nor the S3 bucket and keys saved on Site settings. The copy backs up to its own volume, and its backup history starts empty. If it replaces the Dokploy installation, set S3 on the copy's Site settings only after the old one is switched off, or each will delete the other's backups. The site address and maintenance mode saved on Site settings aren't copied either.
- Phones need HTTPS. Put the container behind a proxy or tunnel with a domain, then set `APP_URL` and `TRUST_PROXY=true` in `.env`.
- If sudo on the Dokploy server is set to require a terminal (`requiretty`), the script can't use it; add the user to the `docker` group instead.

## Personal report archive

Users can upload past monthly PDFs (up to 3 MB) in Settings → Report archive or archive a past report directly from the report screen. Each upload is a separate snapshot. Reports use the existing S3_BUCKET, S3_PREFIX, S3_REGION, S3_ENDPOINT, S3_FORCE_PATH_STYLE, S3_SSE and AWS credentials configuration. The application needs PutObject, GetObject and DeleteObject on `<S3_PREFIX>/reports/*`. Keep the bucket private. Report keys are isolated per user and all API operations enforce ownership. Reports are not rotated by BACKUP_KEEP. Startup migration creates report_archives metadata, which is included in database dumps; S3 objects themselves need bucket-level backup/versioning if required. Restoring older metadata may omit newer archive records. Deletes use S3 DeleteObject; bucket versioning/lifecycle policies determine retention of previous versions.
