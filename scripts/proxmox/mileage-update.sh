#!/usr/bin/env bash
# Mileage Tracker updater for a Proxmox LXC container made by mileage-lxc-from-dokploy.sh.
# It runs on the container itself (not inside Docker), so the app never needs control of Docker.
#
#   mileage-update install        set it up: shared folder, systemd timer, compose volume (run once, as root)
#   mileage-update set-token      store a GitHub token read from standard input (for a private repository)
#   mileage-update check          see whether a newer version is on GitHub
#   mileage-update update         install the newest version now
#   mileage-update status         show what the app sees
#   mileage-update                what the timer runs every two minutes: answer the app's requests (Check now,
#                                 Update now), check every six hours, and install at the set time if automatic
#
# The app and the updater share /var/lib/mileage-updates (the app sees it as /updates):
#   config.env   written by the app from Site settings: UPDATE_MODE (off|notify|auto), UPDATE_TIME, UPDATE_BRANCH
#   request      written by the app: "action=check" or "action=install", and who asked
#   status.json  written here: versions, what's available, how the last check and update went
#   update.log   written here: the output of the last update, shown in the app
set -euo pipefail

# (The MU_* variables only exist so the tests can run it somewhere else.)
APP=${MU_APP:-/opt/mileage-tracker}
SRC=$APP/src
STATE=${MU_STATE:-/var/lib/mileage-updates}
TOKEN_FILE=${MU_TOKEN_FILE:-/etc/mileage-update/token}
BIN=${MU_BIN:-/usr/local/bin/mileage-update}
PRE=$APP/pre-update
REPO_DEFAULT=https://github.com/LifespanSoftware/mileage-tracker.git
CHECK_EVERY=$((6 * 3600))
LOG=$STATE/update.log

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
say() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }
# A value from a KEY=value file (the app's .env or config.env); quotes around the value are removed.
get() { local v; v=$(grep -m1 "^$2=" "$1" 2>/dev/null | cut -d= -f2-) || true; v=${v#\'}; v=${v%\'}; printf '%s' "$v"; }
json() { # a JSON string
  local s=${1-}
  s=${s//\\/\\\\}; s=${s//\"/\\\"}; s=${s//$'\n'/\\n}; s=${s//$'\r'/}; s=${s//$'\t'/ }
  printf '"%s"' "$s"
}

# ── Remembered state (plain files in $STATE) ──
remember() { printf '%s' "$2" >"$STATE/.$1"; }
recall() { cat "$STATE/.$1" 2>/dev/null || true; }

write_status() { # write_status STATE
  local tmp=$STATE/.status.tmp
  {
    printf '{"state":%s,"updatedAt":%s,' "$(json "$1")" "$(json "$(now)")"
    printf '"current":{"version":%s,"sha":%s},' "$(json "$(current_version)")" "$(json "$(recall installed_sha)")"
    printf '"latest":{"version":%s,"sha":%s,"checkedAt":%s,"error":%s},' \
      "$(json "$(recall latest_version)")" "$(json "$(recall latest_sha)")" "$(json "$(recall checked_at)")" "$(json "$(recall check_error)")"
    printf '"available":%s,' "$(if update_available; then echo true; else echo false; fi)"
    printf '"lastUpdate":{"at":%s,"ok":%s,"from":%s,"to":%s,"message":%s,"by":%s},' \
      "$(json "$(recall last_at)")" "$( [[ $(recall last_ok) == yes ]] && echo true || echo false)" \
      "$(json "$(recall last_from)")" "$(json "$(recall last_to)")" "$(json "$(recall last_message)")" "$(json "$(recall last_by)")"
    printf '"mode":%s,"time":%s,"branch":%s,"repo":%s,"token":%s,"updater":%s}\n' \
      "$(json "$(mode)")" "$(json "$(update_time)")" "$(json "$(branch)")" "$(json "$(repo)")" \
      "$( [[ -s $TOKEN_FILE ]] && echo true || echo false)" "$(json "2")"
  } >"$tmp"
  chmod 644 "$tmp"
  mv "$tmp" "$STATE/status.json"
}

mode() { local m; m=$(get "$STATE/config.env" UPDATE_MODE); [[ $m == off || $m == auto ]] && echo "$m" || echo notify; }
update_time() { local t; t=$(get "$STATE/config.env" UPDATE_TIME); [[ $t =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] && echo "$t" || echo 03:30; }
branch() { local b; b=$(get "$STATE/config.env" UPDATE_BRANCH); [[ $b =~ ^[A-Za-z0-9._/-]+$ ]] && echo "$b" || echo main; }
repo() { local r; r=$(recall repo); echo "${r:-$REPO_DEFAULT}"; }
port() { local p; p=$(get "$APP/.env" APP_PORT); echo "${p:-3000}"; }
current_version() { curl -fsS --max-time 5 "http://127.0.0.1:$(port)/api/health" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'; }
update_available() {
  local latest; latest=$(recall latest_sha)
  [[ -n $latest ]] || return 1
  local installed; installed=$(recall installed_sha)
  if [[ -n $installed ]]; then [[ $latest != "$installed" ]]; else [[ $(recall latest_version) != "$(current_version)" ]]; fi
}

# git with the token (if there is one) in an HTTP header given through the environment: never on a command
# line, never saved in the repository's config.
git_auth() {
  if [[ -s $TOKEN_FILE ]]; then
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader \
      GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$(tr -d '[:space:]' <"$TOKEN_FILE")" | base64 -w0)" \
      git "$@"
  else
    git "$@"
  fi
}

do_check() {
  write_status checking
  mkdir -p "$SRC"
  [[ -d $SRC/.git ]] || git -C "$SRC" init -q
  local err
  if err=$(git_auth -C "$SRC" fetch -q --depth 1 "$(repo)" "$(branch)" 2>&1); then
    remember latest_sha "$(git -C "$SRC" rev-parse FETCH_HEAD)"
    remember latest_version "$(git -C "$SRC" show FETCH_HEAD:server/package.json | sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' | head -n1)"
    remember check_error ''
  else
    if grep -qiE 'authentication|could not read Username|403|not found' <<<"$err"; then
      remember check_error "GitHub refused: the repository is private or the token is wrong. Set one with: mileage-update set-token"
    else
      remember check_error "$(tail -n 1 <<<"$err")"
    fi
  fi
  remember checked_at "$(now)"
  write_status idle
}

do_update() { # do_update WHO
  local by=$1
  do_check
  if [[ -n $(recall check_error) ]]; then
    remember last_at "$(now)"; remember last_ok no; remember last_by "$by"
    remember last_message "Couldn't get the new version: $(recall check_error)"
    write_status idle; return 1
  fi
  local from to sha pg
  from=$(current_version); to=$(recall latest_version); sha=$(recall latest_sha)
  pg=$(get "$APP/.env" PG_MAJOR); pg=${pg:-16}
  remember last_at "$(now)"; remember last_by "$by"; remember last_from "$from"; remember last_to "$to"
  write_status installing
  : >"$LOG"
  # Each step only runs if the one before worked (set -e doesn't apply inside a block followed by ||).
  local step=''
  {
    say "Updating from ${from:-unknown} to $to ($sha), asked for by $by" &&
    cd "$APP" &&
    step='the database backup' && say "Backing up the database first" && mkdir -p "$PRE" &&
    docker compose exec -T db pg_dump -U mileage -Fc mileage >"$PRE/before-$to-$(date +%Y%m%d-%H%M%S).dump" &&
    { ls -1t "$PRE"/*.dump 2>/dev/null | tail -n +4 | xargs -r rm -f; true; } &&   # keep the newest three
    step='getting the code' && git -C "$SRC" checkout -qf "$sha" &&
    { docker image inspect mileage-tracker:local >/dev/null 2>&1 && docker tag mileage-tracker:local mileage-tracker:previous; true; } &&
    step='the build' && say "Building version $to" &&
    docker build -t mileage-tracker:local --build-arg "PG_CLIENT_VERSION=$pg" "$SRC" &&
    step='starting it' && say "Starting it" &&
    docker compose up -d app
  } >>"$LOG" 2>&1 || { rollback "The update stopped at $step" "$from"; return 1; }

  for _ in $(seq 1 60); do
    [[ $(current_version) == "$to" ]] && break
    sleep 3
  done
  if [[ $(current_version) != "$to" ]]; then
    rollback "Version $to didn't start in three minutes" "$from"; return 1
  fi
  remember installed_sha "$sha"
  remember last_ok yes; remember last_message "Updated to $to"
  say "Done: running $to" >>"$LOG"
  # The updater keeps itself up to date too.
  if [[ -f $SRC/scripts/proxmox/mileage-update.sh ]]; then install -m 755 "$SRC/scripts/proxmox/mileage-update.sh" "$BIN"; fi
  write_status idle
}

rollback() { # rollback WHY FROM
  {
    say "$1. Going back to the previous version."
    cd "$APP"
    if docker image inspect mileage-tracker:previous >/dev/null 2>&1; then
      docker tag mileage-tracker:previous mileage-tracker:local
      docker compose up -d app
    fi
  } >>"$LOG" 2>&1 || true
  remember last_ok no
  remember last_message "$1. Went back to ${2:-the previous version}; the database backup from just before is in $PRE. See the update log."
  write_status idle
}

cmd_install() {
  [[ $EUID -eq 0 ]] || { echo "Run as root." >&2; exit 1; }
  [[ -f $APP/docker-compose.yml ]] || { echo "No Mileage Tracker in $APP (made by mileage-lxc-from-dokploy.sh)." >&2; exit 1; }
  command -v git >/dev/null || apt-get install -y -q git >/dev/null
  # Copy this script to where the timer runs it from (unless it is already that copy). A failure here stops
  # the install, rather than leaving a timer that runs nothing.
  if [[ $(readlink -f "$0") != "$(readlink -f "$BIN" 2>/dev/null || true)" ]]; then
    install -D -m 755 "$0" "$BIN"
  fi
  [[ -x $BIN ]] || { echo "The updater couldn't be put at $BIN" >&2; exit 1; }
  mkdir -p "$STATE" /etc/mileage-update
  chmod 700 /etc/mileage-update
  chown 1000:1000 "$STATE"   # the app runs as uid 1000 inside Docker and writes config.env and requests
  chmod 755 "$STATE"
  [[ -n ${REPO:-} ]] && remember repo "$REPO"
  # The app sees the shared folder as /updates.
  if ! grep -q '/var/lib/mileage-updates:/updates' "$APP/docker-compose.yml"; then
    sed -i 's#^      - backups:/backups$#      - backups:/backups\n      - /var/lib/mileage-updates:/updates#' "$APP/docker-compose.yml"
    grep -q '/var/lib/mileage-updates:/updates' "$APP/docker-compose.yml" || { echo "Couldn't add the shared folder to docker-compose.yml" >&2; exit 1; }
  fi
  cat >/etc/systemd/system/mileage-update.service <<'UNIT'
[Unit]
Description=Mileage Tracker updater
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/local/bin/mileage-update
UNIT
  cat >/etc/systemd/system/mileage-update.timer <<'UNIT'
[Unit]
Description=Mileage Tracker updater: answer the app and check for updates
[Timer]
OnBootSec=1min
OnUnitActiveSec=2min
[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now mileage-update.timer >/dev/null
  (cd "$APP" && docker compose up -d app >/dev/null 2>&1)
  write_status idle
  echo "Updater installed at $BIN. The app shows it on Settings, Status. Check now: $BIN check"
}

cmd_set_token() {
  mkdir -p /etc/mileage-update && chmod 700 /etc/mileage-update
  local t; t=$(tr -d '[:space:]')
  [[ -n $t ]] || { echo "No token given (pipe it in, or type it and press Ctrl+D)." >&2; exit 1; }
  (umask 077; printf '%s' "$t" >"$TOKEN_FILE")
  echo "Token saved in $TOKEN_FILE"
}

# The timer: answer a request from the app, otherwise check now and then and install at the set time.
cmd_tick() {
  local request=$STATE/request
  if [[ -f $request ]]; then
    local action by
    action=$(get "$request" action); by=$(get "$request" by); rm -f "$request"
    case $action in
      check) do_check ;;
      install) do_update "${by:-the app}" || true ;;
    esac
    return
  fi
  [[ $(mode) == off ]] && { write_status idle; return; }
  local checked; checked=$(recall checked_at)
  if [[ -z $checked ]] || (( $(date +%s) - $(date -d "$checked" +%s) > CHECK_EVERY )); then do_check; fi
  # Automatic: install in the hour after the set time (in the app's time zone), once a day.
  if [[ $(mode) == auto ]] && update_available; then
    local tz; tz=$(get "$APP/.env" TZ)
    local nowm setm today
    nowm=$(TZ=${tz:-UTC} date +%H%M); setm=$(update_time); setm=${setm/:/}
    today=$(TZ=${tz:-UTC} date +%F)
    if (( 10#$nowm >= 10#$setm && 10#$nowm < 10#$setm + 100 )) && [[ $(recall auto_tried) != "$today" ]]; then
      remember auto_tried "$today"
      do_update "automatic update" || true
      return
    fi
  fi
  write_status idle
}

case ${1:-tick} in
  install) cmd_install ;;
  set-token) cmd_set_token ;;
  check) exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock 9; do_check; cat "$STATE/status.json" ;;
  update) exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock 9; do_update "${SUDO_USER:-root} on the container" ;;
  status) cat "$STATE/status.json" 2>/dev/null || echo "Not set up yet: mileage-update install" ;;
  tick) exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock -n 9 || exit 0; cmd_tick ;;
  -h|--help) sed -n '2,20p' "$0" ;;
  *) echo "Unknown command: $1 (see --help)" >&2; exit 2 ;;
esac
