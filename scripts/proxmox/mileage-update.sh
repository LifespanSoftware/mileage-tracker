#!/usr/bin/env bash
# Mileage Tracker updater for a Proxmox LXC container made by mileage-lxc-from-dokploy.sh.
# It runs on the container itself (not inside Docker), so the app never needs control of Docker.
#
#   mileage-update install        set it up: shared folder, systemd timer, compose volume (run once, as root)
#   mileage-update deploy-key     make a read-only SSH deploy key for a private repository and show it to add
#                                 to GitHub (used instead of a token; removes the token once the key works)
#   mileage-update set-token      store a GitHub token read from standard input (the older way, for a private
#                                 repository; a deploy key is used instead when there is one)
#   mileage-update check          see whether a newer version is on GitHub
#   mileage-update update         install the newest version now
#   mileage-update versions       list the versions kept on the container, to go back to
#   mileage-update goback TAG     go back (or forward) to a kept version: TAG is the first column of versions
#   mileage-update resume         start automatic updates again after going back (going back holds them)
#   mileage-update status         show what the app sees
#   mileage-update safe           say whether now is a safe moment for an automatic update, and if not why
#   mileage-update                what the timer runs every two minutes, and the moment the app asks: answer
#                                 the app's requests (Check now, Update now, Go back to this version), check
#                                 every six hours, and if automatic, install in the window at a safe moment
#
# The app and the updater share /var/lib/mileage-updates (the app sees it as /updates):
#   config.env   written by the app from Site settings: UPDATE_MODE (auto|notify|off, auto if not set),
#                UPDATE_TIME and UPDATE_UNTIL (the window for automatic updates), UPDATE_BRANCH
#   ready.txt    written by the app every minute: "at=<epoch seconds>" and a "wait=<reason>" line for each
#                reason not to update now (a backup or job running, someone using the app, the last backup failed)
#   request      written by the app: "action=check", "action=install", "action=goback" with "tag=..." or
#                "action=resume", and who asked
#   status.json  written here: versions, what's available, the kept versions, how the last check and update
#                went, the steps of an update while it runs, GitHub's checks on the new version, and what an
#                automatic update is waiting for
#
# An automatic update waits for a safe moment: inside the window (UPDATE_TIME to UPDATE_UNTIL, in the app's
# time zone), with the app saying nothing is going on, room on the disk to build, and GitHub's checks (CI)
# passed on the new commit. It tries again every two minutes until the window closes.
#   update.log   written here: the output of the last update, shown in the app
#
# Each version installed is kept as a Docker image (mileage-tracker:keep-<commit>), the newest few of them,
# so the app can go back to one. Going back changes the app only: the data stays as it is (the database
# only ever gains tables and columns, so an older version still runs on it), after a backup of it. A release
# that changes the database so older versions can't read it raises "databaseFormat" in server/package.json;
# the app reports the database's format on /api/health, and a kept version older than that is refused.
# Going back to anything but the newest version holds automatic updates until an admin resumes them.
set -euo pipefail

# (The MU_* variables only exist so the tests can run it somewhere else.)
APP=${MU_APP:-/opt/mileage-tracker}
SRC=$APP/src
STATE=${MU_STATE:-/var/lib/mileage-updates}
TOKEN_FILE=${MU_TOKEN_FILE:-/etc/mileage-update/token}
KEY_FILE=${MU_KEY_FILE:-/etc/mileage-update/deploy_key}
KNOWN_HOSTS=${MU_KNOWN_HOSTS:-/etc/mileage-update/known_hosts}
# GitHub's published SSH host key (github.com → Settings → SSH keys docs, "GitHub's SSH key fingerprints"),
# so the first connection can't be to an impostor. If GitHub ever changes it, update this line.
GITHUB_HOST_KEY='github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'
BIN=${MU_BIN:-/usr/local/bin/mileage-update}
UNITS=${MU_UNITS:-/etc/systemd/system}
PRE=$APP/pre-update
IMAGE=mileage-tracker
KEEP_VERSIONS=${MU_KEEP_VERSIONS:-3}   # versions kept to go back to, as well as the one running
VERSIONS=$STATE/.versions             # one per line, newest first: tag, version, commit, installed at, database format (tabs)
WAIT_TRIES=${MU_WAIT_TRIES:-60}         # times 3 seconds: how long a new version has to start
REPO_DEFAULT=https://github.com/LifespanSoftware/mileage-tracker.git
CHECK_EVERY=$((6 * 3600))
GITHUB_API=${MU_GITHUB_API:-https://api.github.com}
MIN_FREE_KB=${MU_MIN_FREE_KB:-$((2 * 1024 * 1024))}   # room needed to build a new version: 2 GB
READY_STALE=300                                       # seconds after which the app's ready.txt is out of date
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
    printf '"window":{"from":%s,"until":%s},"ci":{"sha":%s,"state":%s,"detail":%s},' "$(json "$(update_time)")" "$(json "$(until_time)")" \
      "$(json "$(recall ci_sha)")" "$(json "$(recall ci_state)")" "$(json "$(recall ci_detail)")"
    printf '"autoWait":%s,' "$(auto_wait_json)"
    printf '"versions":%s,"held":%s,"hold":%s,"database":%s,"progress":%s,' "$(versions_json)" \
      "$( [[ -n $(recall hold_at) ]] && echo true || echo false)" "$(hold_json)" "$(db_format)" \
      "$(if [[ $1 == installing ]]; then progress_json; else echo null; fi)"
    printf '"mode":%s,"time":%s,"branch":%s,"repo":%s,"token":%s,"auth":%s,"deployKey":%s,"updater":%s}\n' \
      "$(json "$(mode)")" "$(json "$(update_time)")" "$(json "$(branch)")" "$(json "$(repo)")" \
      "$( [[ -s $TOKEN_FILE ]] && echo true || echo false)" "$(json "$(auth_kind)")" \
      "$(json "$(cat "$KEY_FILE.pub" 2>/dev/null || true)")" "$(json "5")"
  } >"$tmp"
  chmod 644 "$tmp"
  mv "$tmp" "$STATE/status.json"
}

mode() { local m; m=$(get "$STATE/config.env" UPDATE_MODE); [[ $m == off || $m == notify ]] && echo "$m" || echo auto; }
update_time() { local t; t=$(get "$STATE/config.env" UPDATE_TIME); [[ $t =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] && echo "$t" || echo 03:30; }
# The end of the window: UPDATE_UNTIL, else two hours after UPDATE_TIME.
until_time() {
  local t; t=$(get "$STATE/config.env" UPDATE_UNTIL)
  if [[ $t =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ && $t != "$(update_time)" ]]; then echo "$t"; return; fi
  local m; m=$(( ($(minutes "$(update_time)") + 120) % 1440 ))
  printf '%02d:%02d\n' $((m / 60)) $((m % 60))
}
minutes() { local h=${1%%:*} m=${1##*:}; echo $((10#$h * 60 + 10#$m)); }
# Whether now (in the app's time zone) is inside the window; it can run past midnight.
in_window() {
  local tz; tz=$(get "$APP/.env" TZ)
  local n f u; n=$(minutes "${MU_NOW:-$(TZ=${tz:-UTC} date +%H:%M)}"); f=$(minutes "$(update_time)"); u=$(minutes "$(until_time)")
  if (( f < u )); then (( n >= f && n < u )); else (( n >= f || n < u )); fi
}
branch() { local b; b=$(get "$STATE/config.env" UPDATE_BRANCH); [[ $b =~ ^[A-Za-z0-9._/-]+$ ]] && echo "$b" || echo main; }
repo() { local r; r=$(recall repo); echo "${r:-$REPO_DEFAULT}"; }
port() { local p; p=$(get "$APP/.env" APP_PORT); echo "${p:-3000}"; }
hold_json() {
  [[ -n $(recall hold_at) ]] || { echo null; return; }
  printf '{"at":%s,"by":%s,"from":%s,"to":%s}' "$(json "$(recall hold_at)")" "$(json "$(recall hold_by)")" \
    "$(json "$(recall hold_from)")" "$(json "$(recall hold_to)")"
}
hold_clear() { rm -f "$STATE"/.hold_at "$STATE"/.hold_by "$STATE"/.hold_from "$STATE"/.hold_to "$STATE"/.hold_sha; }
# The database's format, as the running app reports it (1 when it doesn't say).
db_format() { local f; f=$(curl -fsS --max-time 5 "http://127.0.0.1:$(port)/api/health" 2>/dev/null | sed -n 's/.*"database":\([0-9]*\).*/\1/p'); echo "${f:-1}"; }
# The database format a version's source writes (1 when its package.json doesn't say).
src_format() { local f; f=$(sed -n 's/.*"databaseFormat": *\([0-9]*\).*/\1/p' "$SRC/server/package.json" 2>/dev/null | head -n1); echo "${f:-1}"; }
current_version() { curl -fsS --max-time 5 "http://127.0.0.1:$(port)/api/health" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'; }
update_available() {
  local latest; latest=$(recall latest_sha)
  [[ -n $latest ]] || return 1
  local installed; installed=$(recall installed_sha)
  if [[ -n $installed ]]; then [[ $latest != "$installed" ]]; else [[ $(recall latest_version) != "$(current_version)" ]]; fi
}

# ── Progress: the steps of an update or a go-back, which the app shows as they happen ──
progress_start() { # progress_start KIND TARGET STEP...
  remember p_kind "$1"; remember p_target "$2"; shift 2
  local IFS='|'; remember p_steps "$*"
  remember p_step 0; remember p_started "$(now)"
  write_status installing
}
progress() { remember p_step "$1"; write_status installing; }   # progress STEP (counting from 0)
progress_target() { remember p_target "$1"; write_status installing; }
progress_end() { rm -f "$STATE"/.p_kind "$STATE"/.p_target "$STATE"/.p_steps "$STATE"/.p_step "$STATE"/.p_started; }
progress_json() {
  local steps=() out='' s
  IFS='|' read -r -a steps <<<"$(recall p_steps)"
  for s in "${steps[@]}"; do out+="${out:+,}$(json "$s")"; done
  printf '{"kind":%s,"target":%s,"steps":[%s],"step":%s,"startedAt":%s}' "$(json "$(recall p_kind)")" \
    "$(json "$(recall p_target)")" "$out" "$(recall p_step | tr -cd 0-9 | sed 's/^$/0/')" "$(json "$(recall p_started)")"
}

# ── Kept versions: Docker images to go back to ──
tag_for() { # tag_for COMMIT VERSION: the image tag a version is kept under
  if [[ -n $1 ]]; then echo "keep-${1:0:12}"
  elif [[ -n $2 ]]; then echo "keep-v${2//[^A-Za-z0-9_.-]/_}"
  else echo "keep-$(date +%Y%m%d%H%M%S)"; fi
}
versions_json() {
  local out='' tag ver sha at fmt cur; cur=$(recall current_tag)
  if [[ -f $VERSIONS ]]; then
    while IFS=$'\t' read -r tag ver sha at fmt; do
      [[ -n $tag ]] || continue
      out+="${out:+,}$(printf '{"tag":%s,"version":%s,"sha":%s,"installedAt":%s,"database":%s,"current":%s}' "$(json "$tag")" "$(json "$ver")" \
        "$(json "$sha")" "$(json "$at")" "${fmt:-1}" "$( [[ $tag == "$cur" ]] && echo true || echo false)")"
    done <"$VERSIONS"
  fi
  printf '[%s]' "$out"
}
# Add a version to the list (if it isn't there), then drop the oldest beyond KEEP_VERSIONS, never the one
# running, and delete their images.
keep_version() { # keep_version TAG VERSION COMMIT INSTALLED_AT [DATABASE_FORMAT]
  touch "$VERSIONS"
  if ! cut -f1 "$VERSIONS" | grep -qxF "$1"; then
    { printf '%s\t%s\t%s\t%s\t%s\n' "$1" "${2:-unknown}" "$3" "$4" "${5:-1}"; cat "$VERSIONS"; } >"$VERSIONS.tmp" && mv "$VERSIONS.tmp" "$VERSIONS"
  fi
  local cur n=0 tag rest; cur=$(recall current_tag)
  : >"$VERSIONS.tmp"
  while IFS=$'\t' read -r tag rest; do
    [[ -n $tag ]] || continue
    if [[ $tag == "$cur" ]] || (( n < KEEP_VERSIONS + 1 )); then
      printf '%s\t%s\n' "$tag" "$rest" >>"$VERSIONS.tmp"; n=$((n + 1))
    else
      docker rmi "$IMAGE:$tag" >/dev/null 2>&1 || true
    fi
  done <"$VERSIONS"
  mv "$VERSIONS.tmp" "$VERSIONS"
}
version_line() { [[ -f $VERSIONS ]] && grep -m1 "^$1"$'\t' "$VERSIONS"; }   # version_line TAG
# The version running before the first update that keeps versions: keep its image too, so there's
# something to go back to straight away.
adopt_current() {
  [[ -n $(recall current_tag) ]] && return 0
  docker image inspect "$IMAGE:local" >/dev/null 2>&1 || return 0
  local v sha tag; v=$(current_version); sha=$(recall installed_sha); tag=$(tag_for "$sha" "$v")
  docker tag "$IMAGE:local" "$IMAGE:$tag" && remember current_tag "$tag" && keep_version "$tag" "$v" "$sha" "" "$(db_format)"
}
backup_db() { # backup_db NAME: a database backup in $PRE, keeping the newest three
  mkdir -p "$PRE" &&
  docker compose exec -T db pg_dump -U mileage -Fc mileage >"$PRE/$1-$(date +%Y%m%d-%H%M%S).dump" &&
  # On the Tavvi.app network database, the Network Manager makes the backup that matters (versions before 1.2.14 don't have the file).
  docker compose exec -T app sh -c '[ ! -f src/network-backup.js ] || exec node src/network-backup.js "$1"' sh "$1" &&
  { ls -1t "$PRE"/*.dump 2>/dev/null | tail -n +4 | xargs -r rm -f; true; }
}
wait_for() { # wait_for VERSION: until the app answers with it, up to three minutes
  local _
  for _ in $(seq 1 "$WAIT_TRIES"); do
    [[ $(current_version) == "$1" ]] && return 0
    sleep 3
  done
  [[ $(current_version) == "$1" ]]
}

# ── A safe moment for an automatic update ──
# owner/name on GitHub, for its API.
gh_slug() {
  [[ -n ${MU_GITHUB_SLUG:-} ]] && { echo "$MU_GITHUB_SLUG"; return; }
  local r; r=$(repo)
  if [[ $r =~ github\.com[:/]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/?$ ]]; then echo "${BASH_REMATCH[1]}/${BASH_REMATCH[2]%.git}"; else return 1; fi
}
# GitHub's checks (CI) on the newest commit: passed, failed, pending, or unknown when they can't be seen (no
# checks, or a private repository read with a deploy key, which can't use the API). A pass is
# remembered; a failure is asked about again, because the failed check may have been run again and passed.
ci_check() {
  local sha; sha=$(recall latest_sha)
  [[ -n $sha ]] || return 0
  if [[ $(recall ci_sha) == "$sha" && $(recall ci_state) == passed ]]; then return 0; fi
  local slug body hdr state detail
  remember ci_sha "$sha"
  if ! slug=$(gh_slug); then
    remember ci_state unknown; remember ci_detail "The repository isn't on GitHub, so its checks can't be seen."; return 0
  fi
  hdr=$(mktemp); chmod 600 "$hdr"
  printf 'Accept: application/vnd.github+json\n' >"$hdr"
  [[ -s $TOKEN_FILE ]] && printf 'Authorization: Bearer %s\n' "$(tr -d '[:space:]' <"$TOKEN_FILE")" >>"$hdr"
  # The token goes in a header file, never on the command line.
  body=$(curl -fsS --max-time 20 -H @"$hdr" "$GITHUB_API/repos/$slug/commits/$sha/check-runs?per_page=100" 2>/dev/null) || body=''
  rm -f "$hdr"
  if [[ -z $body ]]; then
    state=unknown; detail="GitHub's checks couldn't be read (a private repository needs a token for this)."
  elif grep -qE '"total_count": *0[,}]' <<<"$body"; then
    state=unknown; detail='This commit has no checks on GitHub.'
  elif grep -qE '"conclusion": *"(failure|cancelled|timed_out|action_required|startup_failure)"' <<<"$body"; then
    state=failed; detail="GitHub's checks failed on the new version, so it won't install by itself."
  elif grep -qE '"status": *"(queued|in_progress|waiting|pending|requested)"' <<<"$body"; then
    state=pending; detail="GitHub's checks are still running."
  else
    state=passed; detail="GitHub's checks passed."
  fi
  remember ci_state "$state"; remember ci_detail "$detail"
}
free_kb() { df -Pk "$APP" 2>/dev/null | awk 'NR==2 {print $4}'; }
short_of_room() { local free; free=$(free_kb); [[ $free =~ ^[0-9]+$ ]] && (( free < MIN_FREE_KB )); }
# Docker keeps every build's leftovers, which slowly fill the disk. Clear them: never a version that is kept to go
# back to (those have a tag), and never the data.
clean_docker() {
  docker builder prune -af >/dev/null 2>&1 || true
  docker image prune -f >/dev/null 2>&1 || true
}
# Each reason not to update automatically right now, one per line; nothing when it's a safe moment.
safe_reasons() {
  local ready=$STATE/ready.txt at
  at=$(get "$ready" at)
  if [[ ! $at =~ ^[0-9]+$ ]] || (( $(date +%s) - at > READY_STALE )); then
    echo "The app isn't saying what it's doing (it may be stopped or still starting)."
  else
    grep '^wait=' "$ready" | cut -d= -f2- || true
  fi
  if short_of_room; then
    echo "Not enough room on the disk to build the new version ($(( $(free_kb) / 1024 )) MB free, $((MIN_FREE_KB / 1024)) MB needed)."
  fi
  # GitHub's checks matter only while there's a new version to install.
  update_available || return 0
  case $(recall ci_state) in
    failed) echo "$(recall ci_detail)" ;;
    pending) echo "GitHub's checks on the new version are still running." ;;
  esac
}
auto_wait_json() {
  local at; at=$(recall wait_at)
  [[ -n $at ]] || { echo null; return; }
  local out='' r
  while IFS= read -r r; do [[ -n $r ]] && out+="${out:+,}$(json "$r")"; done <"$STATE/.wait_reasons"
  printf '{"at":%s,"version":%s,"reasons":[%s]}' "$(json "$at")" "$(json "$(recall wait_version)")" "$out"
}
clear_wait() { rm -f "$STATE/.wait_at" "$STATE/.wait_reasons" "$STATE/.wait_version"; }

# How the updater signs in to GitHub: a deploy key (preferred), a token, or not at all (a public repository).
auth_kind() {
  if [[ -s $KEY_FILE ]] && ssh_repo >/dev/null; then echo deploy-key
  elif [[ -s $TOKEN_FILE ]]; then echo token
  else echo none; fi
}
# The repository's SSH address, for the deploy key: git@github.com:owner/name.git
ssh_repo() {
  local r; r=$(repo)
  if [[ $r =~ ^https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/?$ ]]; then
    echo "git@github.com:${BASH_REMATCH[1]}/${BASH_REMATCH[2]%.git}.git"
  elif [[ $r =~ ^(ssh://)?git@github\.com[:/] ]]; then echo "$r"
  else return 1; fi
}
# Where to fetch from: the SSH address with a deploy key, otherwise the address as given.
fetch_url() { if [[ $(auth_kind) == deploy-key ]]; then ssh_repo; else repo; fi; }

# git with the deploy key or the token. The key is used only for this repository, with GitHub's host key
# pinned. The token goes in an HTTP header given through the environment: never on a command line, never
# saved in the repository's config.
git_auth() {
  local kind; kind=$(auth_kind)
  if [[ $kind == deploy-key ]]; then
    [[ -s $KNOWN_HOSTS ]] || printf '%s\n' "$GITHUB_HOST_KEY" >"$KNOWN_HOSTS"
    GIT_SSH_COMMAND="ssh -i $KEY_FILE -o IdentitiesOnly=yes -o UserKnownHostsFile=$KNOWN_HOSTS -o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=20" \
      git "$@"
  elif [[ $kind == token ]]; then
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader \
      GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$(tr -d '[:space:]' <"$TOKEN_FILE")" | base64 -w0)" \
      git "$@"
  else
    git "$@"
  fi
}

do_check() { # do_check [STATE]: STATE is installing when it's the first step of an update
  local during=${1:-}
  write_status "${during:-checking}"
  mkdir -p "$SRC"
  [[ -d $SRC/.git ]] || git -C "$SRC" init -q
  local err
  if err=$(git_auth -C "$SRC" fetch -q --depth 1 "$(fetch_url)" "$(branch)" 2>&1); then
    remember latest_sha "$(git -C "$SRC" rev-parse FETCH_HEAD)"
    remember latest_version "$(git -C "$SRC" show FETCH_HEAD:server/package.json | sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' | head -n1)"
    remember check_error ''
    ci_check
  else
    if grep -qiE 'Host key verification failed|REMOTE HOST IDENTIFICATION' <<<"$err"; then
      remember check_error "GitHub's SSH host key didn't match the one the updater expects. Check GitHub's published fingerprints before changing $KNOWN_HOSTS."
    elif grep -qiE 'connection timed out|connection refused|port 22' <<<"$err"; then
      remember check_error "Couldn't reach GitHub over SSH: $(grep -m1 -iE 'ssh:|connect' <<<"$err" || tail -n 1 <<<"$err"). The container needs outgoing port 22 to github.com."
    elif [[ $(auth_kind) == deploy-key ]] && grep -qiE 'permission denied|publickey|not found|could not read from remote' <<<"$err"; then
      remember check_error "GitHub refused the deploy key: add it to the repository (Settings, Deploy keys). Show it with: mileage-update deploy-key"
    elif grep -qiE 'authentication|could not read Username|403|not found' <<<"$err"; then
      remember check_error "GitHub refused: the repository is private or the token is wrong. Make a deploy key with: mileage-update deploy-key"
    else
      remember check_error "$(tail -n 1 <<<"$err")"
    fi
  fi
  remember checked_at "$(now)"
  write_status "${during:-idle}"
}

do_update() { # do_update WHO
  local by=$1
  progress_start update "" "Getting the new version from GitHub" "Backing up the database" "Building the new version" \
    "Restarting" "Checking it started"
  do_check installing
  if [[ -n $(recall check_error) ]]; then
    remember last_at "$(now)"; remember last_ok no; remember last_by "$by"
    remember last_message "Couldn't get the new version: $(recall check_error)"
    progress_end; write_status idle; return 1
  fi
  local from to sha pg tag
  from=$(current_version); to=$(recall latest_version); sha=$(recall latest_sha); tag=$(tag_for "$sha" "$to")
  pg=$(get "$APP/.env" PG_MAJOR); pg=${pg:-16}
  remember last_at "$(now)"; remember last_by "$by"; remember last_from "$from"; remember last_to "$to"
  progress_target "$to"
  : >"$LOG"
  # Each step only runs if the one before worked (set -e doesn't apply inside a block followed by ||).
  local step=''
  {
    say "Updating from ${from:-unknown} to $to ($sha), asked for by $by" &&
    cd "$APP" &&
    adopt_current &&
    step='the database backup' && progress 1 && say "Backing up the database first" && backup_db "before-$to" &&
    step='getting the code' && git -C "$SRC" checkout -qf "$sha" &&
    { docker image inspect "$IMAGE:local" >/dev/null 2>&1 && docker tag "$IMAGE:local" "$IMAGE:previous"; true; } &&
    step='the build' && progress 2 && say "Building version $to" &&
    docker build -t "$IMAGE:local" --build-arg "PG_CLIENT_VERSION=$pg" "$SRC" &&
    docker tag "$IMAGE:local" "$IMAGE:$tag" &&
    step='restarting' && progress 3 && say "Restarting with version $to" &&
    docker compose up -d app
  } >>"$LOG" 2>&1 || { rollback "The update stopped at $step" "$from" "$tag"; return 1; }

  progress 4
  wait_for "$to" || { rollback "Version $to didn't start in three minutes" "$from" "$tag"; return 1; }
  remember installed_sha "$sha"
  remember current_tag "$tag"; keep_version "$tag" "$to" "$sha" "$(now)" "$(src_format)"
  hold_clear; remember auto_failed_sha ''; clear_wait
  remember last_ok yes; remember last_message "Updated to $to"
  say "Done: running $to" >>"$LOG"
  clean_docker
  # The updater keeps itself up to date too.
  if [[ -f $SRC/scripts/proxmox/mileage-update.sh ]]; then install -m 755 "$SRC/scripts/proxmox/mileage-update.sh" "$BIN"; fi
  progress_end; write_status idle
}

# Go back (or forward again) to a kept version. Only the app changes; the data stays, after a backup.
do_goback() { # do_goback TAG WHO
  local tag=$1 by=$2 line ver sha at fmt from need
  remember last_at "$(now)"; remember last_by "$by"
  if ! line=$(version_line "$tag") || [[ -z $tag ]]; then
    remember last_ok no; remember last_message "That version isn't kept on the container any more."
    write_status idle; return 1
  fi
  IFS=$'\t' read -r tag ver sha at fmt <<<"$line"
  if [[ $tag == "$(recall current_tag)" ]]; then
    remember last_ok yes; remember last_message "Already running $ver."
    write_status idle; return 0
  fi
  need=$(db_format)
  if (( ${fmt:-1} < need )); then
    remember last_ok no
    remember last_message "Version $ver can't read the database as it is now (it was changed by a newer version), so the app wasn't changed."
    write_status idle; return 1
  fi
  from=$(current_version)
  remember last_from "$from"; remember last_to "$ver"
  progress_start goback "$ver" "Backing up the database" "Switching to version $ver" "Restarting" "Checking it started"
  : >"$LOG"
  local step=''
  {
    say "Going from ${from:-unknown} to version $ver ($tag), asked for by $by" &&
    cd "$APP" &&
    adopt_current &&
    step='the database backup' && say "Backing up the database first" && backup_db "before-going-to-$ver" &&
    step='switching' && progress 1 &&
    { docker image inspect "$IMAGE:$tag" >/dev/null 2>&1 || { say "The image for $ver ($IMAGE:$tag) isn't on the container"; false; }; } &&
    docker tag "$IMAGE:$tag" "$IMAGE:local" &&
    step='restarting' && progress 2 && say "Restarting with version $ver" &&
    docker compose up -d app
  } >>"$LOG" 2>&1 || { rollback "Going to $ver stopped at $step" "$from"; return 1; }

  progress 3
  wait_for "$ver" || { rollback "Version $ver didn't start in three minutes" "$from"; return 1; }
  remember current_tag "$tag"; remember installed_sha "$sha"
  # Going back holds automatic updates until an admin resumes them; going to the newest version doesn't need to.
  if [[ -n $sha && $sha == "$(recall latest_sha)" ]]; then hold_clear
  else remember hold_at "$(now)"; remember hold_by "$by"; remember hold_from "$from"; remember hold_to "$ver"; fi
  remember last_ok yes
  remember last_message "Now running $ver. Your data is as it was; the database backup from just before is in $PRE.$( [[ -n $(recall hold_at) ]] && echo ' Automatic updates are held until you resume them.')"
  say "Done: running $ver" >>"$LOG"
  progress_end; write_status idle
}

rollback() { # rollback WHY FROM [FAILED_TAG]: back to the version that was running
  local back; back=$(recall current_tag)
  progress_start undo "${2:-}" "Going back to ${2:-the previous version}"
  {
    say "$1. Going back to ${2:-the previous version}."
    cd "$APP"
    if [[ -n $back ]] && docker image inspect "$IMAGE:$back" >/dev/null 2>&1; then
      docker tag "$IMAGE:$back" "$IMAGE:local"
    elif docker image inspect "$IMAGE:previous" >/dev/null 2>&1; then
      docker tag "$IMAGE:previous" "$IMAGE:local"
    fi
    docker compose up -d app
    # The image of a version that didn't start isn't kept.
    [[ -n ${3:-} && $3 != "$back" ]] && ! version_line "$3" >/dev/null && docker rmi "$IMAGE:$3" >/dev/null 2>&1
    true
  } >>"$LOG" 2>&1 || true
  remember last_ok no
  remember last_message "$1. Went back to ${2:-the previous version}; the database backup from just before is in $PRE. See the update log."
  progress_end; write_status idle
}

# The systemd units: a timer every two minutes, and a path unit that starts it the moment the app asks.
write_units() {
  cat >"$UNITS/mileage-update.service" <<'UNIT'
[Unit]
Description=Mileage Tracker updater
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/local/bin/mileage-update
UNIT
  cat >"$UNITS/mileage-update.timer" <<'UNIT'
[Unit]
Description=Mileage Tracker updater: answer the app and check for updates
[Timer]
OnBootSec=1min
OnUnitActiveSec=2min
[Install]
WantedBy=timers.target
UNIT
  cat >"$UNITS/mileage-update.path" <<'UNIT'
[Unit]
Description=Mileage Tracker updater: answer the app as soon as it asks
[Path]
PathExists=/var/lib/mileage-updates/request
Unit=mileage-update.service
[Install]
WantedBy=paths.target
UNIT
  systemctl daemon-reload
  systemctl enable --now mileage-update.timer mileage-update.path >/dev/null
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
  write_units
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

# A read-only deploy key for the repository: made once, shown to add on GitHub, then tried. Once it works
# the token (if there was one) is removed, since the key replaces it.
cmd_deploy_key() {
  [[ $EUID -eq 0 || -n ${MU_KEY_FILE:-} ]] || { echo "Run as root." >&2; exit 1; }
  local slug; slug=$(ssh_repo) || { echo "$(repo) isn't a GitHub repository, so a deploy key can't be used." >&2; exit 1; }
  slug=${slug#*github.com[:/]}; slug=${slug%.git}
  command -v ssh-keygen >/dev/null || apt-get install -y -q openssh-client >/dev/null
  mkdir -p "$(dirname "$KEY_FILE")" && chmod 700 "$(dirname "$KEY_FILE")"
  if [[ ! -s $KEY_FILE ]]; then
    ssh-keygen -q -t ed25519 -N '' -C "mileage-update@$(hostname)" -f "$KEY_FILE"
    echo "Made a new deploy key."
  fi
  printf '%s\n' "$GITHUB_HOST_KEY" >"$KNOWN_HOSTS"
  cat <<MSG

Add this key to GitHub: https://github.com/$slug/settings/keys/new
  Title: Mileage Tracker updater ($(hostname))
  Key:   $(cat "$KEY_FILE.pub")
Leave "Allow write access" off: the updater only reads.

MSG
  if [[ -t 0 && ${1:-} != --no-wait ]]; then
    read -rp "Press Enter once it's added (Ctrl+C to do it later)... " _
  else
    echo "Once it's added, run: mileage-update check"; write_status idle; return 0
  fi
  exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock 9
  do_check
  if [[ -n $(recall check_error) ]]; then
    echo "Not working yet: $(recall check_error)" >&2; exit 1
  fi
  echo "The deploy key works: version $(recall latest_version) is on GitHub."
  if [[ -s $TOKEN_FILE ]]; then
    rm -f "$TOKEN_FILE"; write_status idle
    echo "The GitHub token isn't needed any more and has been removed. You can delete it on GitHub too."
  fi
}

# Automatic updates: in the window, at a safe moment. None while held (after going back, until an admin
# resumes them), nor a version that already failed to install by itself. What it waits for is shown in the app.
auto_tick() {
  if ! { [[ $(mode) == auto ]] && [[ -z $(recall hold_at) ]] && update_available && [[ $(recall latest_sha) != "$(recall auto_failed_sha)" ]]; }; then
    clear_wait; return 0
  fi
  in_window || return 0
  [[ $(recall ci_state) =~ ^(pending|failed)$ || $(recall ci_sha) != "$(recall latest_sha)" ]] && ci_check
  # Short of room: clear Docker's leftovers once for each new version, then see if there's enough.
  if short_of_room && [[ $(recall cleaned_sha) != "$(recall latest_sha)" ]]; then
    clean_docker; remember cleaned_sha "$(recall latest_sha)"
  fi
  local reasons; reasons=$(safe_reasons)
  if [[ -n $reasons ]]; then
    printf '%s\n' "$reasons" >"$STATE/.wait_reasons"; remember wait_at "$(now)"; remember wait_version "$(recall latest_version)"
    return 0
  fi
  clear_wait
  do_update "automatic update" || remember auto_failed_sha "$(recall latest_sha)"
}

do_resume() { # do_resume WHO
  if [[ -n $(recall hold_at) ]]; then
    hold_clear; remember last_at "$(now)"; remember last_by "$1"; remember last_ok yes
    remember last_message "Automatic updates resumed."
  fi
  write_status idle
}

# The timer: answer a request from the app, otherwise check now and then and install at the set time.
cmd_tick() {
  # An updater that replaced itself from a version without the path unit adds it.
  if [[ $EUID -eq 0 && -z ${MU_STATE:-} && -d $UNITS && ! -f $UNITS/mileage-update.path ]] && command -v systemctl >/dev/null; then
    write_units || true
  fi
  local request=$STATE/request
  if [[ -f $request ]]; then
    local action by tag
    action=$(get "$request" action); by=$(get "$request" by); tag=$(get "$request" tag); rm -f "$request"
    case $action in
      check) do_check ;;
      install) do_update "${by:-the app}" || true ;;
      goback) do_goback "$tag" "${by:-the app}" || true ;;
      resume) do_resume "${by:-the app}" ;;
    esac
    return
  fi
  [[ $(mode) == off ]] && { write_status idle; return; }
  local checked; checked=$(recall checked_at)
  if [[ -z $checked ]] || (( $(date +%s) - $(date -d "$checked" +%s) > CHECK_EVERY )); then do_check; fi
  auto_tick
  write_status idle
}

case ${1:-tick} in
  install) cmd_install ;;
  deploy-key) cmd_deploy_key "${2:-}" ;;
  set-token) cmd_set_token ;;
  check) exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock 9; do_check; cat "$STATE/status.json" ;;
  update) exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock 9; do_update "${SUDO_USER:-root} on the container" ;;
  goback) exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock 9; do_goback "${2:-}" "${SUDO_USER:-root} on the container" ;;
  resume) exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock 9; do_resume "${SUDO_USER:-root} on the container"; echo "Automatic updates are on again." ;;
  safe)
    r=$( { exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock 9; ci_check; write_status idle; safe_reasons; } )
    w="window $(update_time) to $(until_time), $(in_window && echo 'open now' || echo 'closed now')"
    if [[ -n $r ]]; then printf 'Not a safe moment (%s):\n%s\n' "$w" "$(sed 's/^/  - /' <<<"$r")"; else echo "A safe moment ($w)."; fi ;;
  versions)
    cur=$(recall current_tag)
    if [[ -s $VERSIONS ]]; then
      while IFS=$'\t' read -r t v c a _; do printf '%-20s %-10s %-12s %s%s\n' "$t" "$v" "${c:0:12}" "${a:-before}" "$( [[ $t == "$cur" ]] && echo '  (running)')"; done <"$VERSIONS"
    else echo "No versions kept yet: they're kept from the next update on."; fi ;;
  status) cat "$STATE/status.json" 2>/dev/null || echo "Not set up yet: mileage-update install" ;;
  # Busy (an update from the command line): wait a little, so the path unit doesn't start it over and over.
  tick) exec 9>"${MU_LOCK:-/run/mileage-update.lock}"; flock -n 9 || { sleep 10; exit 0; }; cmd_tick ;;
  -h|--help) sed -n '2,42p' "$0" ;;
  *) echo "Unknown command: $1 (see --help)" >&2; exit 2 ;;
esac
