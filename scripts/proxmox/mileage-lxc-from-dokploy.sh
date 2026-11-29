#!/usr/bin/env bash
# Mileage Tracker: a new Proxmox LXC container restored from the Dokploy installation.
#
# Run as root on the Proxmox host:
#   bash mileage-lxc-from-dokploy.sh --dokploy-host dokploy.lan --ssh-user chris
#
# What it does:
#   1. Connects to the Dokploy server over SSH as an ordinary user and runs docker there with
#      sudo (it asks for the sudo password once; nothing needs root logins over SSH).
#   2. Finds the Mileage Tracker app container and takes a fresh backup of its database
#      (or copies the newest backup file from its /backups folder, or one you name).
#   3. Copies the app's Docker image, so the new copy runs exactly the version that is live.
#   4. Creates an unprivileged Debian LXC with Docker, restores the backup into a new
#      Postgres of the same major version, and starts the app on port 3000.
#
# The Dokploy installation is only read from: nothing there is stopped or changed.
# S3 settings are NOT copied, so the new copy can never delete the live installation's
# backups ("Backups to keep" prunes the bucket). It backs up to its own local volume.
#
# Run with --help for every option. Each one can also be given as an environment variable
# (shown in brackets); anything not given is asked for.
set -Eeuo pipefail

# ── Settings ──
DOKPLOY_HOST=${DOKPLOY_HOST:-}
SSH_USER=${SSH_USER:-}
SSH_PORT=${SSH_PORT:-22}
SSH_KEY=${SSH_KEY:-}
APP_CONTAINER=${APP_CONTAINER:-}
BACKUP=${BACKUP:-live}                # live | latest | mileage-....dump (a file in the app's /backups)
DUMP_FILE=${DUMP_FILE:-}              # a .dump file on this Proxmox host instead
APP_SOURCE=${APP_SOURCE:-image}       # image (copy from Dokploy) | git (build from the repository)
REPO=${REPO:-https://github.com/LifespanSoftware/mileage-tracker.git}
BRANCH=${BRANCH:-main}
PG_MAJOR=${PG_MAJOR:-}                # detected from the live database when empty
CTID=${CTID:-}
CT_HOSTNAME=${CT_HOSTNAME:-mileage-tracker}
STORAGE=${STORAGE:-}
TEMPLATE_STORAGE=${TEMPLATE_STORAGE:-}
BRIDGE=${BRIDGE:-vmbr0}
IP=${IP:-dhcp}                        # dhcp or CIDR, e.g. 192.168.1.50/24
GATEWAY=${GATEWAY:-}
VLAN=${VLAN:-}
CORES=${CORES:-2}
MEMORY=${MEMORY:-2048}
DISK=${DISK:-8}
APP_PORT=${APP_PORT:-3000}
APP_URL=${APP_URL:-}
TRUST_PROXY=${TRUST_PROXY:-false}
ASSUME_YES=${ASSUME_YES:-0}

# Settings copied from the live app. JWT_SECRET keeps everyone signed in.
COPY_VARS=(JWT_SECRET TZ SESSION_DAYS BACKUP_TIME SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASS SMTP_FROM)

usage() {
  cat <<'EOF'
Usage: mileage-lxc-from-dokploy.sh [options]

Dokploy server
  --dokploy-host HOST     Dokploy server address                      [DOKPLOY_HOST]
  --ssh-user USER         SSH user (needs sudo, or the docker group)  [SSH_USER]
  --ssh-port PORT         SSH port (22)                               [SSH_PORT]
  --ssh-key FILE          Private key (default: ssh's own choice)     [SSH_KEY]
  --container NAME        App container on Dokploy (found if omitted) [APP_CONTAINER]
  --backup WHAT           live (a fresh backup, default), latest (newest file in the
                          app's /backups) or a file name from there   [BACKUP]
  --dump-file FILE        Use a .dump file on this host instead       [DUMP_FILE]
  --app-source image|git  Copy the live image (default) or build it   [APP_SOURCE]
  --repo URL, --branch B  Repository and branch for --app-source git  [REPO, BRANCH]
  --pg-version N          Postgres major version (default: the live one) [PG_MAJOR]

New container
  --ctid ID               Container ID (default: next free)           [CTID]
  --hostname NAME         (mileage-tracker)                           [CT_HOSTNAME]
  --storage NAME          Disk storage (default: local-lvm or first)  [STORAGE]
  --template-storage NAME Template storage (default: local or first)  [TEMPLATE_STORAGE]
  --bridge NAME           (vmbr0)                                     [BRIDGE]
  --ip dhcp|CIDR          (dhcp)                                      [IP]
  --gateway IP            Needed with a fixed IP                      [GATEWAY]
  --vlan TAG                                                          [VLAN]
  --cores N (2), --memory MB (2048), --disk GB (8)                    [CORES, MEMORY, DISK]
  --port PORT             Port the app listens on (3000)              [APP_PORT]
  --app-url URL           The new copy's address, if it has one       [APP_URL]
  --trust-proxy           It sits behind a proxy or tunnel            [TRUST_PROXY=true]
  -y, --yes               Don't ask for confirmation                  [ASSUME_YES=1]
EOF
}

while [[ $# -gt 0 ]]; do
  case $1 in
    --dokploy-host) DOKPLOY_HOST=$2; shift ;;
    --ssh-user) SSH_USER=$2; shift ;;
    --ssh-port) SSH_PORT=$2; shift ;;
    --ssh-key) SSH_KEY=$2; shift ;;
    --container) APP_CONTAINER=$2; shift ;;
    --backup) BACKUP=$2; shift ;;
    --dump-file) DUMP_FILE=$2; shift ;;
    --app-source) APP_SOURCE=$2; shift ;;
    --repo) REPO=$2; shift ;;
    --branch) BRANCH=$2; shift ;;
    --pg-version) PG_MAJOR=$2; shift ;;
    --ctid) CTID=$2; shift ;;
    --hostname) CT_HOSTNAME=$2; shift ;;
    --storage) STORAGE=$2; shift ;;
    --template-storage) TEMPLATE_STORAGE=$2; shift ;;
    --bridge) BRIDGE=$2; shift ;;
    --ip) IP=$2; shift ;;
    --gateway) GATEWAY=$2; shift ;;
    --vlan) VLAN=$2; shift ;;
    --cores) CORES=$2; shift ;;
    --memory) MEMORY=$2; shift ;;
    --disk) DISK=$2; shift ;;
    --port) APP_PORT=$2; shift ;;
    --app-url) APP_URL=$2; shift ;;
    --trust-proxy) TRUST_PROXY=true ;;
    -y|--yes) ASSUME_YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

# ── Output ──
if [[ -t 1 ]]; then B=$'\e[1m' G=$'\e[32m' Y=$'\e[33m' R=$'\e[31m' N=$'\e[0m'; else B='' G='' Y='' R='' N=''; fi
step() { printf '\n%s==> %s%s\n' "$B" "$*" "$N"; }
ok()   { printf '%s  ✓ %s%s\n' "$G" "$*" "$N"; }
warn() { printf '%s  ! %s%s\n' "$Y" "$*" "$N" >&2; }
die()  { printf '%s  ✗ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
ask() { # ask VAR "Question" [default]
  local __v=$1 __q=$2 __d=${3:-} __a
  [[ -n ${!__v:-} ]] && return 0
  read -rp "$__q${__d:+ [$__d]}: " __a </dev/tty
  printf -v "$__v" '%s' "${__a:-$__d}"
}
safe() { [[ $1 =~ ^[A-Za-z0-9_.-]+$ ]]; }

# ── Checks ──
[[ $EUID -eq 0 ]] || die "Run this as root on the Proxmox host."
for c in pct pveam pvesm pvesh ssh base64 gzip openssl; do
  command -v "$c" >/dev/null || die "'$c' was not found. Run this on a Proxmox VE host."
done
[[ $BACKUP == live || $BACKUP == latest || $BACKUP =~ ^mileage-[A-Za-z0-9_-]+\.dump$ ]] \
  || die "--backup must be live, latest or a backup file name like mileage-2026-11-29_02-00-00-000-ab12cd.dump"
[[ $APP_SOURCE == image || $APP_SOURCE == git ]] || die "--app-source must be image or git"
[[ -z $DUMP_FILE || -f $DUMP_FILE ]] || die "No such file: $DUMP_FILE"
[[ $APP_PORT =~ ^[0-9]+$ ]] || die "--port must be a number"

WORK=$(mktemp -d /tmp/mileage-lxc.XXXXXX)
chmod 700 "$WORK"
SSH_OPTS=()
CREATED_CT=''
cleanup() {
  local status=$?
  if [[ ${#SSH_OPTS[@]} -gt 0 ]]; then ssh "${SSH_OPTS[@]}" -O exit "$SSH_USER@$DOKPLOY_HOST" 2>/dev/null || true; fi
  rm -rf "$WORK"   # holds the database dump and secrets
  if [[ $status -ne 0 && -n $CREATED_CT ]]; then
    warn "Container $CREATED_CT was left as it is, to look at. Remove it with: pct stop $CREATED_CT; pct destroy $CREATED_CT"
  fi
}
trap cleanup EXIT
trap 'warn "Stopped at line $LINENO."' ERR

# Only needed when something has to come from Dokploy.
NEED_SSH=1
[[ -n $DUMP_FILE && $APP_SOURCE == git && -n $PG_MAJOR ]] && NEED_SSH=0

# ── 1. Connect to Dokploy ──
USE_SUDO=0
SUDO_PASS=''
remote() { # remote 'shell script' [args...]: run on Dokploy as root (via sudo); stdout passes through.
  local b64; b64=$(printf '%s' "$1" | base64 -w0); shift
  local cmd="sh -c \"\$(echo $b64 | base64 -d)\" mileage $*"
  if [[ $USE_SUDO == 1 ]]; then
    printf '%s\n' "$SUDO_PASS" | ssh "${SSH_OPTS[@]}" "$SSH_USER@$DOKPLOY_HOST" "sudo -S -p '' $cmd"
  else
    ssh "${SSH_OPTS[@]}" "$SSH_USER@$DOKPLOY_HOST" "$cmd" </dev/null
  fi
}

if [[ $NEED_SSH == 1 ]]; then
  step "Connecting to the Dokploy server"
  ask DOKPLOY_HOST "Dokploy server address"
  ask SSH_USER "SSH user on it"
  [[ -n $DOKPLOY_HOST && -n $SSH_USER ]] || die "The Dokploy address and SSH user are needed."
  SSH_OPTS=(-p "$SSH_PORT" -o ControlMaster=auto -o "ControlPath=$WORK/ssh-%C" -o ControlPersist=600
            -o ServerAliveInterval=30 -o StrictHostKeyChecking=accept-new)
  [[ -n $SSH_KEY ]] && SSH_OPTS+=(-i "$SSH_KEY")
  # One sign-in (password or key), reused by every command after it.
  ssh "${SSH_OPTS[@]}" -fN "$SSH_USER@$DOKPLOY_HOST" </dev/tty || die "Could not connect to $SSH_USER@$DOKPLOY_HOST."
  ok "Connected to $DOKPLOY_HOST as $SSH_USER"

  if ssh "${SSH_OPTS[@]}" "$SSH_USER@$DOKPLOY_HOST" 'docker info >/dev/null 2>&1' </dev/null; then
    ok "$SSH_USER can use docker without sudo"
  else
    USE_SUDO=1
    for attempt in 1 2 3; do
      read -rsp "sudo password for $SSH_USER on $DOKPLOY_HOST: " SUDO_PASS </dev/tty; echo
      if printf '%s\n' "$SUDO_PASS" | ssh "${SSH_OPTS[@]}" "$SSH_USER@$DOKPLOY_HOST" "sudo -S -p '' docker info >/dev/null 2>&1"; then
        ok "sudo works"; break
      fi
      [[ $attempt == 3 ]] && die "sudo did not accept the password, or $SSH_USER may not run docker with sudo."
      warn "That didn't work. Try again."
    done
  fi

  step "Finding Mileage Tracker on Dokploy"
  if [[ -z $APP_CONTAINER ]]; then
    mapfile -t found < <(remote '
      for n in $(docker ps --filter expose=3000/tcp --format "{{.Names}}"); do
        docker exec "$n" cat /app/package.json 2>/dev/null | grep -q "\"mileage-tracker-server\"" && echo "$n"
      done; true')
    if [[ ${#found[@]} -eq 0 ]]; then
      die "No running Mileage Tracker container was found. Name it with --container (see 'docker ps' on Dokploy)."
    elif [[ ${#found[@]} -eq 1 ]]; then
      APP_CONTAINER=${found[0]}
    else
      echo "More than one was found:"
      select APP_CONTAINER in "${found[@]}"; do [[ -n $APP_CONTAINER ]] && break; done </dev/tty
    fi
  fi
  safe "$APP_CONTAINER" || die "That container name doesn't look right: $APP_CONTAINER"
  LIVE_VERSION=$(remote 'docker exec "$1" node -p "require(\"/app/package.json\").version"' "$APP_CONTAINER") \
    || die "Could not read the app in container $APP_CONTAINER."
  ok "Container $APP_CONTAINER, running version $LIVE_VERSION"

  if [[ -z $PG_MAJOR ]]; then
    num=$(remote 'docker exec "$1" sh -c '\''psql "$DATABASE_URL" -tAc "SHOW server_version_num"'\''' "$APP_CONTAINER" | tr -d '[:space:]')
    [[ $num =~ ^[0-9]+$ ]] || die "Could not read the live database's version. Give it with --pg-version."
    PG_MAJOR=$((num / 10000))
  fi
  ok "Postgres $PG_MAJOR"

  # Settings to carry over (never DATABASE_URL, S3 or AWS ones).
  remote 'docker inspect -f "{{range .Config.Env}}{{println .}}{{end}}" "$1"' "$APP_CONTAINER" > "$WORK/live.env"
fi
[[ $PG_MAJOR =~ ^[0-9]+$ ]] || die "--pg-version must be a number, e.g. 16"

# ── 2. The backup ──
step "Getting the backup"
DUMP="$WORK/mileage.dump"
if [[ -n $DUMP_FILE ]]; then
  cp "$DUMP_FILE" "$DUMP"
  ok "Using $DUMP_FILE"
elif [[ $BACKUP == live ]]; then
  remote 'docker exec "$1" sh -c '\''pg_dump --format=custom --no-owner --no-privileges "$DATABASE_URL"'\''' "$APP_CONTAINER" > "$DUMP"
  ok "Took a fresh backup of the live database"
else
  if [[ $BACKUP == latest ]]; then
    BACKUP=$(remote 'docker exec "$1" sh -c "ls -1 /backups 2>/dev/null | grep -E \"^mileage-.*\\.dump\$\" | sort | tail -n 1"' "$APP_CONTAINER")
    [[ -n $BACKUP ]] || die "There are no backup files in the app's /backups folder. Use --backup live instead."
  fi
  safe "$BACKUP" || die "Unexpected backup name: $BACKUP"
  remote 'docker exec "$1" cat "/backups/$2"' "$APP_CONTAINER" "$BACKUP" > "$DUMP"
  ok "Copied $BACKUP"
fi
[[ $(head -c 5 "$DUMP" 2>/dev/null) == PGDMP ]] || die "The backup is empty or isn't a pg_dump file."
ok "$(du -h "$DUMP" | cut -f1) backup"

# ── 3. The app image ──
if [[ $APP_SOURCE == image ]]; then
  step "Copying the app image from Dokploy"
  IMAGE_ID=$(remote 'docker inspect -f "{{.Image}}" "$1"' "$APP_CONTAINER")
  [[ $IMAGE_ID =~ ^sha256:[0-9a-f]+$ ]] || die "Could not find the container's image."
  remote 'docker save "$1" | gzip -1' "$IMAGE_ID" > "$WORK/image.tar.gz"
  gzip -t "$WORK/image.tar.gz" || die "The image copy is damaged."
  ok "$(du -h "$WORK/image.tar.gz" | cut -f1) image (version $LIVE_VERSION)"
fi
# The sudo password isn't needed any more.
SUDO_PASS=''

# ── 4. Settings for the new copy ──
quote() { # a value for a compose .env file: single quotes are taken literally
  [[ $1 == *"'"* ]] && return 1
  printf "'%s'" "$1"
}
{
  echo "# Mileage Tracker, restored from Dokploy on $(date '+%Y-%m-%d %H:%M')."
  echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
  echo "PG_MAJOR=$PG_MAJOR"
  echo "APP_PORT=$APP_PORT"
  echo "TRUST_PROXY=$TRUST_PROXY"
  echo "BACKUP_TARGET=local"
  if [[ -n $APP_URL ]]; then echo "APP_URL=$(quote "$APP_URL")"; fi
  have_jwt=0
  if [[ -f $WORK/live.env ]]; then
    for v in "${COPY_VARS[@]}"; do
      line=$(grep -m1 "^$v=" "$WORK/live.env" || true)
      val=${line#*=}
      if [[ -z $line || -z $val ]]; then continue; fi
      if q=$(quote "$val"); then
        echo "$v=$q"
        if [[ $v == JWT_SECRET ]]; then have_jwt=1; fi
      else warn "$v contains a single quote and was not copied; add it to /opt/mileage-tracker/.env yourself."; fi
    done
  fi
  [[ $have_jwt == 1 ]] || echo "JWT_SECRET=$(openssl rand -hex 32)"
} > "$WORK/app.env"
grep -q '^JWT_SECRET=' "$WORK/live.env" 2>/dev/null || warn "JWT_SECRET wasn't copied, so everyone will have to sign in again."

cat > "$WORK/docker-compose.yml" <<'EOF'
# Mileage Tracker in this container. Settings are in .env next to this file.
services:
  db:
    image: postgres:${PG_MAJOR}-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: mileage
      POSTGRES_USER: mileage
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U mileage -d mileage"]
      interval: 5s
      timeout: 5s
      retries: 20

  app:
    image: mileage-tracker:local
    restart: unless-stopped
    depends_on:
      db:
        condition: service_healthy
    env_file: .env
    environment:
      DATABASE_URL: postgresql://mileage:${POSTGRES_PASSWORD}@db:5432/mileage
    volumes:
      - backups:/backups
    ports:
      - "${APP_PORT:-3000}:3000"

volumes:
  pgdata:
  backups:
EOF

# Runs inside the new container.
cat > "$WORK/setup.sh" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
APP_SOURCE=$1 REPO=$2 BRANCH=$3 PG_MAJOR=$4 APP_PORT=$5
D=/opt/mileage-tracker
export DEBIAN_FRONTEND=noninteractive
cd "$D"

echo "--> Installing Docker"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg git >/dev/null
install -m 0755 -d /etc/apt/keyrings
. /etc/os-release
curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" \
  > /etc/apt/sources.list.d/docker.list
apt-get update -qq
apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null
systemctl enable --now docker >/dev/null

if [[ $APP_SOURCE == image ]]; then
  echo "--> Loading the app image"
  id=$(gunzip -c restore/image.tar.gz | docker load | sed -n 's/^Loaded image ID: //p' | tail -n 1)
  [[ -n $id ]] || { echo "The image did not load." >&2; exit 1; }
  docker tag "$id" mileage-tracker:local
else
  echo "--> Building the app from $REPO ($BRANCH)"
  rm -rf src
  git clone --depth 1 --branch "$BRANCH" "$REPO" src
  docker build -q -t mileage-tracker:local --build-arg "PG_CLIENT_VERSION=$PG_MAJOR" src >/dev/null
fi

echo "--> Starting Postgres $PG_MAJOR"
docker compose up -d --wait db

echo "--> Restoring the backup"
set -a; . ./.env; set +a
docker compose run --rm --no-deps -T app \
  pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction \
  --dbname "postgresql://mileage:${POSTGRES_PASSWORD}@db:5432/mileage" < restore/mileage.dump

echo "--> Starting the app"
docker compose up -d app
for i in $(seq 1 60); do
  if out=$(curl -fsS "http://127.0.0.1:$APP_PORT/api/health" 2>/dev/null); then echo "$out"; break; fi
  [[ $i == 60 ]] && { echo "The app did not start. See: docker compose -f $D/docker-compose.yml logs app" >&2; exit 1; }
  sleep 2
done
docker compose exec -T db psql -U mileage -d mileage -tA -F ' ' -c \
  "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM trips), (SELECT count(*) FROM fuel_purchases)" > restore/counts
rm -f restore/mileage.dump restore/image.tar.gz
EOF

# ── 5. The container ──
step "Planning the container"
[[ -n $CTID ]] || CTID=$(pvesh get /cluster/nextid)
[[ $CTID =~ ^[0-9]+$ ]] || die "Bad container ID: $CTID"
pct status "$CTID" >/dev/null 2>&1 && die "Container $CTID already exists."
[[ -n $STORAGE ]] || STORAGE=$(pvesm status -content rootdir 2>/dev/null | awk 'NR>1 {print $1}' | grep -x local-lvm || pvesm status -content rootdir | awk 'NR>1 {print $1; exit}')
[[ -n $TEMPLATE_STORAGE ]] || TEMPLATE_STORAGE=$(pvesm status -content vztmpl 2>/dev/null | awk 'NR>1 {print $1}' | grep -x local || pvesm status -content vztmpl | awk 'NR>1 {print $1; exit}')
[[ -n $STORAGE && -n $TEMPLATE_STORAGE ]] || die "No storage for containers or templates was found."
NET="name=eth0,bridge=$BRIDGE,ip=$IP"
[[ -n $GATEWAY ]] && NET+=",gw=$GATEWAY"
[[ -n $VLAN ]] && NET+=",tag=$VLAN"
[[ $IP != dhcp && -z $GATEWAY ]] && warn "A fixed IP without --gateway: the container may not reach the internet."

if [[ $APP_SOURCE == image ]]; then APP_DESC="the live image (version ${LIVE_VERSION:-?})"; else APP_DESC="built from $REPO ($BRANCH)"; fi
cat <<EOF

  Container  $CTID ($CT_HOSTNAME), $CORES cores, $MEMORY MB, ${DISK} GB on $STORAGE
  Network    $NET
  App        $APP_DESC, Postgres $PG_MAJOR, port $APP_PORT
  Data       ${DUMP_FILE:-$BACKUP${DOKPLOY_HOST:+ from $DOKPLOY_HOST}}
EOF
if [[ $ASSUME_YES != 1 ]]; then
  read -rp "Create it? [y/N] " a </dev/tty
  [[ $a =~ ^[Yy] ]] || die "Stopped. Nothing was created."
fi

step "Getting the Debian template"
pveam update >/dev/null 2>&1 || warn "Could not refresh the template list; using what is known."
TEMPLATE=$(pveam available --section system | awk '{print $2}' | grep -E '^debian-1[23]-standard_.*_amd64\.tar\.(zst|gz|xz)$' | sort -V | tail -n 1)
[[ -n $TEMPLATE ]] || die "No Debian 12 or 13 template is available (pveam available --section system)."
if ! pveam list "$TEMPLATE_STORAGE" | grep -q "$TEMPLATE"; then
  pveam download "$TEMPLATE_STORAGE" "$TEMPLATE" >/dev/null
fi
ok "$TEMPLATE"

step "Creating container $CTID"
pct create "$CTID" "$TEMPLATE_STORAGE:vztmpl/$TEMPLATE" \
  --hostname "$CT_HOSTNAME" --cores "$CORES" --memory "$MEMORY" --swap 512 \
  --rootfs "$STORAGE:$DISK" --net0 "$NET" --unprivileged 1 --features nesting=1,keyctl=1 \
  --onboot 1 --tags mileage-tracker --description "Mileage Tracker, restored from Dokploy. Files in /opt/mileage-tracker." >/dev/null
CREATED_CT=$CTID
pct start "$CTID"
for i in $(seq 1 30); do
  pct exec "$CTID" -- getent hosts deb.debian.org >/dev/null 2>&1 && break
  [[ $i == 30 ]] && die "Container $CTID has no network. Check --bridge, --ip and --gateway."
  sleep 2
done
ok "Started and online"

step "Installing Mileage Tracker in the container"
pct exec "$CTID" -- mkdir -p /opt/mileage-tracker/restore
pct exec "$CTID" -- chmod 700 /opt/mileage-tracker
pct push "$CTID" "$WORK/app.env" /opt/mileage-tracker/.env --perms 600
pct push "$CTID" "$WORK/docker-compose.yml" /opt/mileage-tracker/docker-compose.yml
pct push "$CTID" "$WORK/setup.sh" /opt/mileage-tracker/restore/setup.sh --perms 700
pct push "$CTID" "$DUMP" /opt/mileage-tracker/restore/mileage.dump --perms 600
[[ $APP_SOURCE == image ]] && pct push "$CTID" "$WORK/image.tar.gz" /opt/mileage-tracker/restore/image.tar.gz
pct exec "$CTID" -- bash /opt/mileage-tracker/restore/setup.sh "$APP_SOURCE" "$REPO" "$BRANCH" "$PG_MAJOR" "$APP_PORT"

read -r n_users n_trips n_fuel < <(pct exec "$CTID" -- cat /opt/mileage-tracker/restore/counts)
CT_IP=$(pct exec "$CTID" -- hostname -I | awk '{print $1}')
CREATED_CT=''

step "Done"
cat <<EOF
  Mileage Tracker is running in container $CTID: ${B}http://$CT_IP:$APP_PORT${N}
  Restored $n_users users, $n_trips journeys and $n_fuel fuel purchases.

  - Everyone signs in with their usual password and two-step codes.
  - Phones need HTTPS to install the app and work offline. Put it behind a proxy or tunnel
    with a domain, then set APP_URL and TRUST_PROXY=true in /opt/mileage-tracker/.env and run:
      pct exec $CTID -- docker compose -f /opt/mileage-tracker/docker-compose.yml up -d
  - Backups go to the container's own "backups" volume. S3 was not copied, on purpose:
    if this copy replaces the Dokploy one, add the S3 settings to .env after switching off
    the old installation, so the two never delete each other's backups.
  - The Claude connector's sign-in was copied too. Sessions connected to the live address
    keep talking to the live installation.
  - Logs: pct exec $CTID -- docker compose -f /opt/mileage-tracker/docker-compose.yml logs -f app
EOF
