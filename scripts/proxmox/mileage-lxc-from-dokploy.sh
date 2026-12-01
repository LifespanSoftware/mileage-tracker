#!/usr/bin/env bash
# Mileage Tracker: a new Proxmox LXC container restored from the Dokploy installation.
#
# Run as root on the Proxmox host:
#   bash mileage-lxc-from-dokploy.sh
# It walks you through the settings in dialogs. Give options on the command line to skip
# them, and -y with everything given to run without questions (see --help).
#
# What it does:
#   1. Connects to the Dokploy server over SSH as an ordinary user and runs docker there with
#      sudo (it asks for the sudo password once; nothing needs root logins over SSH).
#   2. Finds the Mileage Tracker app container and takes a fresh backup of its database
#      (or copies one of the backup files in its /backups folder).
#   3. Copies the app's Docker image, so the new copy runs exactly the version that is live,
#      or builds it from the GitHub repository (a private one needs a token).
#   4. Creates an unprivileged Debian LXC with Docker, restores the backup into a new
#      Postgres of the same major version, and starts the app on port 3000.
#
# The Dokploy installation is only read from: nothing there is stopped or changed.
# S3 settings are NOT copied (neither the environment variables nor S3 settings saved on Site settings),
# so the new copy can never delete the live installation's backups ("Backups to keep" prunes the
# bucket). It backs up to its own local volume. Maintenance mode and the site address saved on Site
# settings aren't copied either, and the backup history (which lists the old server's files) is cleared.
#
# Getting this script from a private repository (the token is read without echoing it):
#   read -rsp "GitHub token: " GITHUB_TOKEN; echo; export GITHUB_TOKEN
#   curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github.raw" \
#     -o mileage-lxc-from-dokploy.sh \
#     "https://api.github.com/repos/LifespanSoftware/mileage-tracker/contents/scripts/proxmox/mileage-lxc-from-dokploy.sh?ref=main"
#   bash mileage-lxc-from-dokploy.sh
# The script then uses the same GITHUB_TOKEN if you choose to build from the repository.
set -euo pipefail

# ── Settings (each can also be an environment variable) ──
DOKPLOY_HOST=${DOKPLOY_HOST:-}
SSH_USER=${SSH_USER:-}
SSH_PORT=${SSH_PORT:-22}
SSH_KEY=${SSH_KEY:-}
APP_CONTAINER=${APP_CONTAINER:-}
BACKUP=${BACKUP:-}                    # live | latest | mileage-....dump (a file in the app's /backups)
DUMP_FILE=${DUMP_FILE:-}              # a .dump file on this Proxmox host instead
APP_SOURCE=${APP_SOURCE:-}            # image (copy from Dokploy) | git (build from the repository)
REPO=${REPO:-https://github.com/LifespanSoftware/mileage-tracker.git}
BRANCH=${BRANCH:-main}
GITHUB_TOKEN=${GITHUB_TOKEN:-${GH_TOKEN:-}}
GITHUB_TOKEN_FILE=${GITHUB_TOKEN_FILE:-}
DEPLOY_KEY=${DEPLOY_KEY:-}            # yes: the updater reads a private repository with a deploy key, not a token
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
UPDATER=${UPDATER:-}                 # yes | no: install the updater (scripts/proxmox/mileage-update.sh)
ADD_UPDATER=${ADD_UPDATER:-}         # a container ID: only add the updater to it
UI=${UI:-auto}                        # auto (dialogs when possible) | plain

# Settings copied from the live app. JWT_SECRET keeps everyone signed in.
# SETTINGS_KEY (if set) decrypts the passwords saved on Site settings, which come across in the database.
COPY_VARS=(JWT_SECRET SETTINGS_KEY TZ SESSION_DAYS BACKUP_TIME SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASS SMTP_FROM)

usage() {
  cat <<'EOF'
Usage: mileage-lxc-from-dokploy.sh [options]

Anything not given is asked for. Each option can also be set as the environment variable
shown in brackets.

Dokploy server
  --dokploy-host HOST     Dokploy server address                      [DOKPLOY_HOST]
  --ssh-user USER         SSH user (needs sudo, or the docker group)  [SSH_USER]
  --ssh-port PORT         SSH port (22)                               [SSH_PORT]
  --ssh-key FILE          Private key (default: ssh's own choice)     [SSH_KEY]
  --container NAME        App container on Dokploy (found if omitted) [APP_CONTAINER]
  --backup WHAT           live (a fresh backup), latest (newest file in the app's
                          /backups) or a file name from there         [BACKUP]
  --dump-file FILE        Use a .dump file on this host instead       [DUMP_FILE]
  --pg-version N          Postgres major version (default: the live one) [PG_MAJOR]

The app
  --app-source image|git  Copy the live image, or build from GitHub   [APP_SOURCE]
  --repo URL, --branch B  Repository and branch for --app-source git  [REPO, BRANCH]
  --github-token-file F   File holding a GitHub token, for a private
                          repository (or set GITHUB_TOKEN)            [GITHUB_TOKEN_FILE]
  --deploy-key            For a private repository, give the updater a read-only
                          deploy key made on the container instead of a token.
                          Offered by itself when only the updater needs GitHub  [DEPLOY_KEY=yes]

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

  The sudo password and GitHub token are asked for without echoing them. For unattended
  runs give them as SUDO_PASSWORD and GITHUB_TOKEN in the environment.

Updates
  --no-updater            Don't install the updater                    [UPDATER=no]
  --add-updater CTID      Only add the updater to a container this script made earlier, e.g. 105.
                          Uses --repo, --branch and a token as above. Then the app can check for
                          and install new versions itself (Settings, Status).

  --plain                 Ask in the terminal instead of dialogs      [UI=plain]
  -y, --yes               Don't ask; use defaults for anything not given [ASSUME_YES=1]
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
    --github-token-file) GITHUB_TOKEN_FILE=$2; shift ;;
    --deploy-key) DEPLOY_KEY=yes ;;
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
    --plain) UI=plain ;;
    --no-updater) UPDATER=no ;;
    --add-updater) ADD_UPDATER=$2; shift ;;
    -y|--yes) ASSUME_YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

# ── Look and feel ──
if [[ -t 1 ]]; then
  B=$'\e[1m' D=$'\e[2m' C=$'\e[36m' G=$'\e[32m' Y=$'\e[33m' R=$'\e[31m' N=$'\e[0m' CL=$'\e[K'
else
  B='' D='' C='' G='' Y='' R='' N='' CL=''
fi
TITLE="Mileage Tracker · Proxmox LXC from Dokploy"
TOTAL_STEPS=6
STEP_NO=0
LOG=/tmp/mileage-lxc-$(date +%Y%m%d-%H%M%S).log
: >"$LOG"; chmod 600 "$LOG"

banner() {
  [[ -t 1 ]] && clear
  printf '%s' "$C$B"
  cat <<'EOF'
   __  __ _ _                         _____               _
  |  \/  (_) | ___  __ _  __ _  ___  |_   _| __ __ _  ___| | _____ _ __
  | |\/| | | |/ _ \/ _` |/ _` |/ _ \   | || '__/ _` |/ __| |/ / _ \ '__|
  | |  | | | |  __/ (_| | (_| |  __/   | || | | (_| | (__|   <  __/ |
  |_|  |_|_|_|\___|\__,_|\__, |\___|   |_||_|  \__,_|\___|_|\_\___|_|
                         |___/
EOF
  printf '%s  New Proxmox LXC container, restored from the Dokploy installation%s\n' "$D" "$N"
}
step() {
  STEP_NO=$((STEP_NO + 1))
  printf '\n%s[%d/%d]%s %s%s%s\n' "$C$B" "$STEP_NO" "$TOTAL_STEPS" "$N" "$B" "$*" "$N"
}
ok()   { printf '  %s✔%s %s\n' "$G" "$N" "$*"; }
info() { printf '  %s•%s %s\n' "$D" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*" >&2; }
die()  {
  printf '\n  %s✖ %s%s\n' "$R$B" "$*" "$N" >&2
  if [[ -s $LOG ]]; then
    printf '%s    Last lines of the log (%s):%s\n' "$D" "$LOG" "$N" >&2
    tail -n 15 "$LOG" | sed 's/^/      /' >&2
  fi
  exit 1
}

# A box sized to its (plain ASCII) lines, so it lines up in any locale.
box() {
  local w=0 l rule
  for l in "$@"; do if [[ ${#l} -gt $w ]]; then w=${#l}; fi; done
  rule=$(printf '%*s' $((w + 4)) '' | sed 's/ /─/g')
  printf '\n  %s╭%s╮%s\n' "$G" "$rule" "$N"
  for l in "$@"; do printf '  %s│%s  %s%*s  %s│%s\n' "$G" "$N" "$B$l$N" $((w - ${#l})) '' "$G" "$N"; done
  printf '  %s╰%s╯%s\n' "$G" "$rule" "$N"
}
# run "message" command...: the command's output goes to the log while a spinner turns.
# Set SPIN_FILE to show a file's size growing (for downloads).
run() {
  local msg=$1; shift
  printf '\n### %s\n' "$msg" >>"$LOG"
  if [[ ! -t 1 ]]; then
    "$@" >>"$LOG" 2>&1 || die "$msg failed."
    ok "$msg"; return 0
  fi
  ( trap - ERR; "$@" ) >>"$LOG" 2>&1 &
  local pid=$! i=0 t0=$SECONDS extra=''
  local frames=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏)
  tput civis 2>/dev/null || true
  while kill -0 "$pid" 2>/dev/null; do
    extra=''
    if [[ -n ${SPIN_FILE:-} && -f ${SPIN_FILE:-} ]]; then extra=" · $(du -h "$SPIN_FILE" | cut -f1)"; fi
    printf '\r  %s%s%s %s%s %s%ds%s%s' "$C" "${frames[i % 10]}" "$N" "$msg" "$extra" "$D" $((SECONDS - t0)) "$N" "$CL"
    i=$((i + 1)); sleep 0.1
  done
  [[ -t 1 ]] && tput cnorm 2>/dev/null || true
  if wait "$pid"; then
    printf '\r%s' "$CL"; ok "$msg$extra $D($((SECONDS - t0))s)$N"
  else
    printf '\r%s' "$CL"; die "$msg failed."
  fi
}

# ── Questions: dialogs (whiptail) when possible, else plain prompts ──
if [[ $UI == auto && $ASSUME_YES != 1 && -t 0 && -t 1 ]] && command -v whiptail >/dev/null; then UI=dialog; else UI=plain; fi
[[ $ASSUME_YES == 1 ]] && UI=plain
cancelled() { [[ -t 1 ]] && clear; die "Cancelled. Nothing was created."; }
wt() { whiptail --backtitle "$TITLE" "$@" 3>&1 1>&2 2>&3; }

ask() { # ask VAR "Question" [default]: only when VAR is empty
  local __v=$1 __q=$2 __d=${3:-} __a
  if [[ -n ${!__v:-} ]]; then return 0; fi
  if [[ $ASSUME_YES == 1 ]]; then printf -v "$__v" '%s' "$__d"; return 0; fi
  if [[ $UI == dialog ]]; then
    __a=$(wt --title "Mileage Tracker" --inputbox "$__q" 10 70 "$__d") || cancelled
  else
    read -rp "  $__q${__d:+ [$__d]}: " __a </dev/tty
    __a=${__a:-$__d}
  fi
  printf -v "$__v" '%s' "$__a"
}
ask_secret() { # ask_secret VAR "Question": only when VAR is empty
  local __v=$1 __q=$2 __a
  if [[ -n ${!__v:-} ]]; then return 0; fi
  [[ $ASSUME_YES == 1 ]] && die "$__q is needed. With -y, give it in the environment."
  if [[ $UI == dialog ]]; then
    __a=$(wt --title "Mileage Tracker" --passwordbox "$__q" 10 70) || cancelled
  else
    read -rsp "  $__q: " __a </dev/tty; echo
  fi
  printf -v "$__v" '%s' "$__a"
}
choose() { # choose VAR "Question" default tag "description" tag "description"...
  local __v=$1 __q=$2 __d=$3; shift 3
  if [[ -n ${!__v:-} ]]; then return 0; fi
  if [[ $ASSUME_YES == 1 ]]; then printf -v "$__v" '%s' "$__d"; return 0; fi
  local __a n=$(( $# / 2 ))
  if [[ $UI == dialog ]]; then
    local extra=(); if [[ ${NOTAGS:-0} == 1 ]]; then extra=(--notags); fi
    __a=$(wt --title "Mileage Tracker" "${extra[@]}" --default-item "$__d" --menu "$__q" $((n + 10)) 76 "$n" "$@") || cancelled
  else
    echo "  $__q"
    local tags=() k=1
    while [[ $# -gt 0 ]]; do tags+=("$1"); printf '    %d) %s  %s%s%s\n' "$k" "$1" "$D" "$2" "$N"; shift 2; k=$((k + 1)); done
    read -rp "  Choose 1-$n [$__d]: " __a </dev/tty
    if [[ $__a =~ ^[0-9]+$ && $__a -ge 1 && $__a -le $n ]]; then __a=${tags[$((__a - 1))]}; else __a=$__d; fi
  fi
  printf -v "$__v" '%s' "$__a"
}
confirm() { # confirm "Question": yes or no
  if [[ $ASSUME_YES == 1 ]]; then return 0; fi
  if [[ $UI == dialog ]]; then wt --title "Mileage Tracker" --yesno "$1" 20 76; return; fi
  local a; read -rp "  $1 [y/N] " a </dev/tty; [[ $a =~ ^[Yy] ]]
}
safe() { [[ $1 =~ ^[A-Za-z0-9_.-]+$ ]]; }

# ── Checks ──
[[ $EUID -eq 0 ]] || die "Run this as root on the Proxmox host."
for c in pct pveam pvesm pvesh ssh base64 gzip openssl curl; do
  command -v "$c" >/dev/null || die "'$c' was not found. Run this on a Proxmox VE host."
done
[[ -z $BACKUP || $BACKUP == live || $BACKUP == latest || $BACKUP =~ ^mileage-[A-Za-z0-9_-]+\.dump$ ]] \
  || die "--backup must be live, latest or a backup file name like mileage-2026-11-29_02-00-00-000-ab12cd.dump"
[[ -z $APP_SOURCE || $APP_SOURCE == image || $APP_SOURCE == git ]] || die "--app-source must be image or git"
[[ -z $DUMP_FILE || -f $DUMP_FILE ]] || die "No such file: $DUMP_FILE"
[[ $APP_PORT =~ ^[0-9]+$ ]] || die "--port must be a number"
if [[ -n $GITHUB_TOKEN_FILE ]]; then
  [[ -r $GITHUB_TOKEN_FILE ]] || die "Can't read $GITHUB_TOKEN_FILE"
  GITHUB_TOKEN=$(tr -d '[:space:]' <"$GITHUB_TOKEN_FILE")
fi
[[ -n $DUMP_FILE ]] && BACKUP=file

WORK=$(mktemp -d /tmp/mileage-lxc.XXXXXX)
chmod 700 "$WORK"
SSH_OPTS=()
CREATED_CT=''
cleanup() {
  local status=$?
  [[ -t 1 ]] && tput cnorm 2>/dev/null || true
  if [[ ${#SSH_OPTS[@]} -gt 0 ]]; then ssh "${SSH_OPTS[@]}" -O exit "$SSH_USER@$DOKPLOY_HOST" 2>/dev/null || true; fi
  rm -rf "$WORK"   # holds the database dump, the token and other secrets
  if [[ $status -ne 0 && -n $CREATED_CT ]]; then
    warn "Container $CREATED_CT was left as it is, to look at. Remove it with: pct stop $CREATED_CT; pct destroy $CREATED_CT"
  fi
}
trap cleanup EXIT
trap 'die "Stopped unexpectedly at line $LINENO."' ERR

banner
if [[ $UI == dialog && -z $ADD_UPDATER ]]; then
  wt --title "Welcome" --yesno "This makes a new LXC container on this Proxmox host running Mileage Tracker, \
with all the data from your Dokploy installation.\n\n\
 • It signs in to the Dokploy server over SSH as an ordinary user and uses sudo there.\n\
 • Nothing on the Dokploy server is stopped or changed.\n\
 • You'll see the plan before anything is created.\n\nCarry on?" 17 76 || cancelled
fi

# ── 1. Where the app comes from ──
# GitHub: the repository's address, and a token if it's private. Used to build from GitHub and by the updater.
GH_SLUG=''
# The token goes to curl in a file, so it never shows in the process list.
gh_api() { # gh_api PATH: prints the HTTP status
  local auth=()
  if [[ -n $GITHUB_TOKEN ]]; then
    printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" >"$WORK/gh-header"
    auth=(-H "@$WORK/gh-header")
  fi
  curl -s -o /dev/null -w '%{http_code}' "${auth[@]}" -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$1"
}
github_access() { # github_access WHY: check the repository and branch can be read, asking for a token if needed
  GH_SLUG=''
  if [[ $REPO =~ ^https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/?$ ]]; then
    GH_SLUG=${BASH_REMATCH[1]}/${BASH_REMATCH[2]%.git}
  fi
  if [[ -z $GH_SLUG ]]; then
    if [[ -n $GITHUB_TOKEN ]]; then warn "The token is only used for github.com repositories; $REPO will be used without it."; GITHUB_TOKEN=''; fi
    return 0
  fi
  # A public repository answers without a token; a private one says 404 until it has one.
  local code; code=$(GITHUB_TOKEN='' gh_api "$GH_SLUG")
  if [[ $code == 200 ]]; then DEPLOY_KEY=''; fi
  # Only the updater needs GitHub (the app isn't built from it): it can use a deploy key instead of a token.
  if [[ $code != 200 && -z $GITHUB_TOKEN && $APP_SOURCE != git ]]; then
    choose DEPLOY_KEY "$GH_SLUG looks private. How should the updater read it?" yes \
      yes "A deploy key: read-only, for this repository only, made on the container (recommended)" \
      no  "A GitHub token"
  fi
  if [[ $DEPLOY_KEY == yes ]]; then
    [[ $code == 200 ]] || ok "The updater will use a deploy key; you'll add it to GitHub once it's made"
    return 0
  fi
  if [[ $code != 200 && -z $GITHUB_TOKEN ]]; then
    info "$GH_SLUG is private (or not found): a token is needed."
    if [[ $UI == dialog ]]; then
      local kept=''
      [[ $UPDATER == yes || -n $ADD_UPDATER ]] && kept='\n\nThe updater keeps it on the container, readable by root only, to check for new versions.'
      wt --title "GitHub token" --msgbox "$GH_SLUG looks private, so a GitHub token is needed $1.\n\n\
Make a fine-grained token at github.com → Settings → Developer settings → Personal access tokens, \
with access to this one repository and \"Contents: Read-only\".$kept" 18 76
    fi
    ask_secret GITHUB_TOKEN "GitHub token for $GH_SLUG"
  fi
  if [[ -n $GITHUB_TOKEN ]]; then
    code=$(gh_api "$GH_SLUG")
    [[ $code == 200 ]] || die "GitHub didn't accept the token for $GH_SLUG (HTTP $code). Check it can read this repository."
    ok "The token can read $GH_SLUG"
  else
    ok "$GH_SLUG is public"
  fi
  code=$(gh_api "$GH_SLUG/branches/$BRANCH")
  [[ $code == 200 ]] || die "There is no branch \"$BRANCH\" in $GH_SLUG."
}

# The updater script: next to this one, else from GitHub.
get_updater() { # get_updater DEST
  local here; here=$(dirname "$(readlink -f "$0")")
  if [[ -f $here/mileage-update.sh ]]; then cp "$here/mileage-update.sh" "$1"; return; fi
  [[ -n $GH_SLUG ]] || { echo "mileage-update.sh isn't next to this script and $REPO isn't on GitHub."; return 1; }
  local auth=()
  if [[ -n $GITHUB_TOKEN ]]; then printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" >"$WORK/gh-header"; auth=(-H "@$WORK/gh-header"); fi
  curl -fsSL "${auth[@]}" -H 'Accept: application/vnd.github.raw' -o "$1" \
    "https://api.github.com/repos/$GH_SLUG/contents/scripts/proxmox/mileage-update.sh?ref=$BRANCH" \
    || { echo "Couldn't download mileage-update.sh from $GH_SLUG ($BRANCH)."; return 1; }
  head -n 1 "$1" | grep -q bash || { echo "What GitHub sent for mileage-update.sh isn't the updater."; return 1; }
}

# Put the updater on a container and run its first check.
install_updater() { # install_updater CTID
  local ct=$1
  get_updater "$WORK/mileage-update.sh"
  pct push "$ct" "$WORK/mileage-update.sh" /root/mileage-update.sh --perms 755
  if [[ -n $GITHUB_TOKEN ]]; then
    printf '%s' "$GITHUB_TOKEN" >"$WORK/updater-token"
    pct exec "$ct" -- bash -c 'mkdir -p /etc/mileage-update && chmod 700 /etc/mileage-update'
    pct push "$ct" "$WORK/updater-token" /etc/mileage-update/token --perms 600
  fi
  pct exec "$ct" -- env REPO="$REPO" bash /root/mileage-update.sh install
  pct exec "$ct" -- rm -f /root/mileage-update.sh
  # By its full path: pct exec doesn't always look in /usr/local/bin.
  if [[ $DEPLOY_KEY == yes ]]; then
    pct exec "$ct" -- /usr/local/bin/mileage-update deploy-key --no-wait
  else
    pct exec "$ct" -- /usr/local/bin/mileage-update check >/dev/null
  fi
}

# With a deploy key: show it to add on GitHub, wait, then check it works. Outside run(), so it can ask.
add_deploy_key() { # add_deploy_key CTID
  local ct=$1 key; [[ $DEPLOY_KEY == yes ]] || return 0
  key=$(pct exec "$ct" -- cat /etc/mileage-update/deploy_key.pub)
  local url="https://github.com/$GH_SLUG/settings/keys/new"
  printf '\n  %sAdd the updater'"'"'s deploy key to GitHub%s\n' "$B" "$N"
  printf '    1. Open %s\n' "$url"
  printf '    2. Title: Mileage Tracker updater (container %s)\n' "$ct"
  printf '    3. Key:\n\n%s\n\n' "$key"
  printf '    4. Leave "Allow write access" off, and Add key.\n\n'
  if [[ $ASSUME_YES == 1 ]]; then
    info "Once it's added: pct exec $ct -- /usr/local/bin/mileage-update check"; return 0
  fi
  local tries=0 a
  while :; do
    read -rp "  Press Enter once it's added (or type skip to do it later): " a </dev/tty
    [[ $a == skip ]] && { info "Later: pct exec $ct -- /usr/local/bin/mileage-update check"; return 0; }
    if pct exec "$ct" -- /usr/local/bin/mileage-update check >/dev/null 2>&1 &&
       ! pct exec "$ct" -- cat /var/lib/mileage-updates/status.json | grep -q '"checkedAt":"[^"]*","error":"[^"]'; then
      ok "GitHub accepts the deploy key"
      if pct exec "$ct" -- test -s /etc/mileage-update/token; then
        pct exec "$ct" -- rm -f /etc/mileage-update/token
        ok "Removed the updater's old GitHub token (delete it on GitHub too)"
      fi
      return 0
    fi
    warn "$(pct exec "$ct" -- cat /var/lib/mileage-updates/status.json | sed -n 's/.*"checkedAt":"[^"]*","error":"\([^"]*\)".*/\1/p')"
    tries=$((tries + 1)); [[ $tries -lt 5 ]] || { info "Later: pct exec $ct -- /usr/local/bin/mileage-update check"; return 0; }
  done
}

# ── --add-updater CTID: only add the updater to a container this script made earlier ──
if [[ -n $ADD_UPDATER ]]; then
  TOTAL_STEPS=2
  step "Container $ADD_UPDATER"
  [[ $ADD_UPDATER =~ ^[0-9]+$ ]] || die "--add-updater needs a container ID"
  [[ $(pct status "$ADD_UPDATER" 2>/dev/null) == *running* ]] || die "Container $ADD_UPDATER isn't running (pct start $ADD_UPDATER)."
  pct exec "$ADD_UPDATER" -- test -f /opt/mileage-tracker/docker-compose.yml || die "Container $ADD_UPDATER has no /opt/mileage-tracker: it wasn't made by this script."
  ok "Mileage Tracker found in container $ADD_UPDATER"
  github_access "for the updater to check for new versions"
  step "Installing the updater"
  run "Installing the updater and checking GitHub" install_updater "$ADD_UPDATER"
  add_deploy_key "$ADD_UPDATER"
  status_json=$(pct exec "$ADD_UPDATER" -- cat /var/lib/mileage-updates/status.json)
  latest=$(sed -n 's/.*"latest":{"version":"\([^"]*\)".*/\1/p' <<<"$status_json")
  current=$(sed -n 's/.*"current":{"version":"\([^"]*\)".*/\1/p' <<<"$status_json")
  gh_error=$(sed -n 's/.*"checkedAt":"[^"]*","error":"\([^"]*\)".*/\1/p' <<<"$status_json")
  [[ -n $gh_error ]] && warn "$gh_error"
  box "The updater is installed in container $ADD_UPDATER" "" "  Running    ${current:-?}" "  On GitHub  ${latest:-?}"
  cat <<MSG

  ${B}Next${N}
  • To install the newest version now, run this here:
      ${D}pct exec $ADD_UPDATER -- /usr/local/bin/mileage-update update${N}
  • From the version with updates in it, the app shows them on Settings, Status, with
    Check now and Update now. On Site settings, Updates, choose whether it only tells you
    about new versions or installs them itself at a set time.

MSG
  exit 0
fi

step "The app"
choose APP_SOURCE "Where should the new container get the app from?" image \
  image "Copy the image running on Dokploy (same version, no GitHub needed)" \
  git   "Build it from the GitHub repository (can be private, with a token)"
choose UPDATER "Keep it up to date from GitHub? The updater checks for new versions, which the app shows; it can also install them itself at a set time." yes \
  yes "Yes, install the updater (recommended)" \
  no  "No, I'll update it myself"
if [[ $APP_SOURCE == git ]]; then
  ask REPO "Repository to build from" "$REPO"
  ask BRANCH "Branch" "$BRANCH"
fi
if [[ $APP_SOURCE == git || $UPDATER == yes ]]; then
  github_access "to download it"
fi
if [[ $APP_SOURCE == git ]]; then ok "Building from $REPO ($BRANCH)"; else ok "Copying the live image from Dokploy"; fi
if [[ $UPDATER == yes ]]; then ok "The updater will be installed"; else info "No updater: update it yourself"; fi

# Only needed when something has to come from Dokploy.
NEED_SSH=1
[[ -n $DUMP_FILE && $APP_SOURCE == git && -n $PG_MAJOR ]] && NEED_SSH=0

# ── 2. Connect to Dokploy ──
step "Dokploy server"
USE_SUDO=0
SUDO_PASS=${SUDO_PASSWORD:-}
remote() { # remote 'shell script' [args...]: run on Dokploy as root (via sudo); stdout passes through.
  local b64; b64=$(printf '%s' "$1" | base64 -w0); shift
  local cmd="sh -c \"\$(echo $b64 | base64 -d)\" mileage $*"
  if [[ $USE_SUDO == 1 ]]; then
    printf '%s\n' "$SUDO_PASS" | ssh "${SSH_OPTS[@]}" "$SSH_USER@$DOKPLOY_HOST" "sudo -S -p '' $cmd"
  else
    ssh "${SSH_OPTS[@]}" "$SSH_USER@$DOKPLOY_HOST" "$cmd" </dev/null
  fi
}

LIVE_VERSION=''
if [[ $NEED_SSH == 1 ]]; then
  ask DOKPLOY_HOST "Dokploy server address (name or IP)"
  ask SSH_USER "SSH user on $DOKPLOY_HOST (an ordinary user with sudo)"
  [[ -n $DOKPLOY_HOST && -n $SSH_USER ]] || die "The Dokploy address and SSH user are needed."
  SSH_OPTS=(-p "$SSH_PORT" -o ControlMaster=auto -o "ControlPath=$WORK/ssh-%C" -o ControlPersist=600
            -o ServerAliveInterval=30 -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15)
  [[ -n $SSH_KEY ]] && SSH_OPTS+=(-i "$SSH_KEY")
  info "Signing in to $SSH_USER@$DOKPLOY_HOST (ssh may ask for a password or key passphrase)"
  # One sign-in, reused by every command after it.
  ssh "${SSH_OPTS[@]}" -fN "$SSH_USER@$DOKPLOY_HOST" || die "Could not connect to $SSH_USER@$DOKPLOY_HOST."
  ok "Connected to $DOKPLOY_HOST as $SSH_USER"

  if ssh "${SSH_OPTS[@]}" "$SSH_USER@$DOKPLOY_HOST" 'docker info >/dev/null 2>&1' </dev/null; then
    ok "$SSH_USER can use docker without sudo"
  else
    USE_SUDO=1
    for attempt in 1 2 3; do
      if [[ -z ${SUDO_PASSWORD:-} ]]; then SUDO_PASS=''; fi
      ask_secret SUDO_PASS "sudo password for $SSH_USER on $DOKPLOY_HOST"
      if printf '%s\n' "$SUDO_PASS" | ssh "${SSH_OPTS[@]}" "$SSH_USER@$DOKPLOY_HOST" "sudo -S -p '' docker info >/dev/null 2>&1"; then
        ok "sudo accepted the password"; break
      fi
      [[ $attempt == 3 || -n ${SUDO_PASSWORD:-} ]] && die "sudo did not accept the password, or $SSH_USER may not run docker with sudo."
      warn "That didn't work. Try again."
    done
  fi

  if [[ -z $APP_CONTAINER ]]; then
    find_app() {
      remote '
        for n in $(docker ps --filter expose=3000/tcp --format "{{.Names}}"); do
          docker exec "$n" cat /app/package.json 2>/dev/null | grep -q "\"mileage-tracker-server\"" && echo "$n"
        done; true' >"$WORK/found"
    }
    run "Looking for Mileage Tracker" find_app
    mapfile -t found <"$WORK/found"
    if [[ ${#found[@]} -eq 0 ]]; then
      die "No running Mileage Tracker container was found. Name it with --container (see 'docker ps' on Dokploy)."
    elif [[ ${#found[@]} -eq 1 ]]; then
      APP_CONTAINER=${found[0]}
    else
      items=(); for f in "${found[@]}"; do items+=("$f" "running container"); done
      choose APP_CONTAINER "More than one Mileage Tracker is running. Which one?" "${found[0]}" "${items[@]}"
    fi
  fi
  safe "$APP_CONTAINER" || die "That container name doesn't look right: $APP_CONTAINER"
  LIVE_VERSION=$(remote 'docker exec "$1" node -p "require(\"/app/package.json\").version"' "$APP_CONTAINER") \
    || die "Could not read the app in container $APP_CONTAINER."
  ok "Found $B$APP_CONTAINER$N, running version $B$LIVE_VERSION$N"

  if [[ -z $PG_MAJOR ]]; then
    num=$(remote 'docker exec "$1" sh -c '\''psql "$DATABASE_URL" -tAc "SHOW server_version_num"'\''' "$APP_CONTAINER" | tr -d '[:space:]')
    [[ $num =~ ^[0-9]+$ ]] || die "Could not read the live database's version. Give it with --pg-version."
    PG_MAJOR=$((num / 10000))
  fi
  ok "Live database: Postgres $PG_MAJOR"

  # Settings to carry over (never DATABASE_URL, S3 or AWS ones).
  remote 'docker inspect -f "{{range .Config.Env}}{{println .}}{{end}}" "$1"' "$APP_CONTAINER" >"$WORK/live.env"

  if [[ -z $BACKUP ]]; then
    remote 'docker exec "$1" sh -c "ls -1 /backups 2>/dev/null | grep -E \"^mileage-.*\\.dump\$\" | sort -r | head -n 15"' \
      "$APP_CONTAINER" >"$WORK/files" || true
    items=(live "A fresh backup of the live database, taken now (recommended)")
    while read -r f; do
      if safe "$f"; then
        # mileage-2026-11-29_02-00-00-000-ab12cd.dump → 2026-11-29 02:00
        when=$(sed -E 's/^mileage-([0-9-]{10})_([0-9]{2})-([0-9]{2}).*/\1 \2:\3/' <<<"$f")
        items+=("$f" "The backup from $when (UTC)")
      fi
    done <"$WORK/files"
    NOTAGS=1 choose BACKUP "Which data should the new container start with?" live "${items[@]}"
  fi
else
  info "Not needed: the backup file and Postgres version were given, and the app is built from GitHub."
fi
[[ $PG_MAJOR =~ ^[0-9]+$ ]] || die "--pg-version must be a number, e.g. 16"

# ── 3. Container settings ──
step "The new container"
[[ -n $CTID ]] || CTID=$(pvesh get /cluster/nextid)
storages() { pvesm status -content "$1" 2>/dev/null | awk 'NR>1 && $3=="active" {printf "%s %s·%.0f_GB_free\n", $1, $2, $6/1048576}'; }
[[ -n $STORAGE ]] || STORAGE=$(storages rootdir | awk '{print $1}' | grep -x local-lvm || storages rootdir | awk '{print $1; exit}')
[[ -n $TEMPLATE_STORAGE ]] || TEMPLATE_STORAGE=$(storages vztmpl | awk '{print $1}' | grep -x local || storages vztmpl | awk '{print $1; exit}')

if [[ $UI == dialog ]]; then
  mode=$(wt --title "Container settings" --menu "Container $CTID with ${CORES} cores, ${MEMORY} MB memory, ${DISK} GB disk on $STORAGE, \
network $BRIDGE ($IP), app on port $APP_PORT." 14 76 2 \
    default  "Use these settings" \
    advanced "Change them") || cancelled
  if [[ $mode == advanced ]]; then
    CTID=$(wt --inputbox "Container ID" 9 60 "$CTID") || cancelled
    CT_HOSTNAME=$(wt --inputbox "Hostname" 9 60 "$CT_HOSTNAME") || cancelled
    items=(); while read -r n d; do items+=("$n" "${d//_/ }"); done < <(storages rootdir)
    [[ ${#items[@]} -gt 0 ]] && { STORAGE=$(wt --default-item "$STORAGE" --menu "Storage for the container's disk" 16 70 6 "${items[@]}") || cancelled; }
    items=(); while read -r n; do items+=("$n" "bridge"); done < <(ip -o link show type bridge 2>/dev/null | awk -F': ' '{print $2}' | cut -d@ -f1)
    [[ ${#items[@]} -gt 0 ]] && { BRIDGE=$(wt --default-item "$BRIDGE" --menu "Network bridge" 16 70 6 "${items[@]}") || cancelled; }
    IP=$(wt --inputbox "IP address: dhcp, or fixed with a prefix like 192.168.1.50/24" 9 70 "$IP") || cancelled
    if [[ $IP != dhcp ]]; then GATEWAY=$(wt --inputbox "Gateway" 9 60 "$GATEWAY") || cancelled; fi
    VLAN=$(wt --inputbox "VLAN tag (leave empty for none)" 9 60 "$VLAN") || cancelled
    CORES=$(wt --inputbox "CPU cores" 9 60 "$CORES") || cancelled
    MEMORY=$(wt --inputbox "Memory (MB)" 9 60 "$MEMORY") || cancelled
    DISK=$(wt --inputbox "Disk size (GB)" 9 60 "$DISK") || cancelled
    APP_PORT=$(wt --inputbox "Port the app listens on" 9 60 "$APP_PORT") || cancelled
    APP_URL=$(wt --inputbox "The new copy's web address, if it will have one (e.g. https://mileage.example.com). Leave empty for none." 10 70 "$APP_URL") || cancelled
    if wt --defaultno --yesno "Will it sit behind a reverse proxy or tunnel (Cloudflare Tunnel, nginx, Caddy…)?" 9 70; then TRUST_PROXY=true; else TRUST_PROXY=false; fi
  fi
fi
[[ $CTID =~ ^[0-9]+$ ]] || die "Bad container ID: $CTID"
pct status "$CTID" >/dev/null 2>&1 && die "Container $CTID already exists."
[[ -n $STORAGE && -n $TEMPLATE_STORAGE ]] || die "No storage for containers or templates was found."
for n in CORES MEMORY DISK APP_PORT; do [[ ${!n} =~ ^[0-9]+$ ]] || die "$n must be a number."; done
[[ -z $VLAN || $VLAN =~ ^[0-9]+$ ]] || die "The VLAN tag must be a number."
NET="name=eth0,bridge=$BRIDGE,ip=$IP"
[[ -n $GATEWAY ]] && NET+=",gw=$GATEWAY"
[[ -n $VLAN ]] && NET+=",tag=$VLAN"
[[ $IP != dhcp && -z $GATEWAY ]] && warn "A fixed IP without a gateway: the container may not reach the internet."

if [[ $APP_SOURCE == image ]]; then APP_DESC="Image copied from Dokploy (version ${LIVE_VERSION:-?})"; else APP_DESC="Built from $REPO ($BRANCH)${GITHUB_TOKEN:+, with a token}"; fi
case $BACKUP in
  live) DATA_DESC="A fresh backup of $APP_CONTAINER on $DOKPLOY_HOST" ;;
  file) DATA_DESC="$DUMP_FILE" ;;
  *) DATA_DESC="$BACKUP from $APP_CONTAINER on $DOKPLOY_HOST" ;;
esac
SUMMARY="Container   $CTID  ($CT_HOSTNAME)
Resources   $CORES cores · $MEMORY MB · $DISK GB on $STORAGE
Network     $BRIDGE · $IP${GATEWAY:+ via $GATEWAY}${VLAN:+ · VLAN $VLAN}
App         $APP_DESC
Database    Postgres $PG_MAJOR
Data        $DATA_DESC
Address     http://<container IP>:$APP_PORT${APP_URL:+  ($APP_URL)}
Backups     Local volume in the container (S3 is not copied)"

if [[ $UI == dialog ]]; then
  wt --title "Ready to create" --yesno "$SUMMARY\n\nCreate the container now?" 20 78 || cancelled
  clear; banner; STEP_NO=3
  echo; sed "s/^/  $D│$N /" <<<"$SUMMARY"
else
  echo; sed "s/^/  $D│$N /" <<<"$SUMMARY"; echo
  confirm "Create it?" || die "Stopped. Nothing was created."
fi

# ── 4. Copy from Dokploy ──
step "Copying from Dokploy"
DUMP="$WORK/mileage.dump"
get_dump() {
  case $BACKUP in
    file) cp "$DUMP_FILE" "$DUMP" ;;
    live) remote 'docker exec "$1" sh -c '\''pg_dump --format=custom --no-owner --no-privileges "$DATABASE_URL"'\''' "$APP_CONTAINER" >"$DUMP" ;;
    latest)
      local f; f=$(remote 'docker exec "$1" sh -c "ls -1 /backups 2>/dev/null | grep -E \"^mileage-.*\\.dump\$\" | sort | tail -n 1"' "$APP_CONTAINER")
      safe "$f" || { echo "There are no backup files in the app's /backups folder."; return 1; }
      remote 'docker exec "$1" cat "/backups/$2"' "$APP_CONTAINER" "$f" >"$DUMP" ;;
    *) safe "$BACKUP" && remote 'docker exec "$1" cat "/backups/$2"' "$APP_CONTAINER" "$BACKUP" >"$DUMP" ;;
  esac
  [[ $(head -c 5 "$DUMP") == PGDMP ]] || { echo "The backup is empty or isn't a pg_dump file."; return 1; }
}
case $BACKUP in live) m="Taking a fresh backup" ;; file) m="Reading $DUMP_FILE" ;; *) m="Copying the backup" ;; esac
SPIN_FILE=$DUMP run "$m" get_dump

if [[ $APP_SOURCE == image ]]; then
  IMAGE_ID=$(remote 'docker inspect -f "{{.Image}}" "$1"' "$APP_CONTAINER")
  [[ $IMAGE_ID =~ ^sha256:[0-9a-f]+$ ]] || die "Could not find the container's image."
  get_image() { remote 'docker save "$1" | gzip -1' "$IMAGE_ID" >"$WORK/image.tar.gz" && gzip -t "$WORK/image.tar.gz"; }
  SPIN_FILE=$WORK/image.tar.gz run "Copying the app image (version $LIVE_VERSION)" get_image
fi
SUDO_PASS=''   # not needed any more
if [[ ${#SSH_OPTS[@]} -gt 0 ]]; then ssh "${SSH_OPTS[@]}" -O exit "$SSH_USER@$DOKPLOY_HOST" 2>/dev/null || true; SSH_OPTS=(); fi

# Settings for the new copy.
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
      else
        warn "$v contains a single quote and was not copied; add it to /opt/mileage-tracker/.env yourself."
      fi
    done
  fi
  if [[ $have_jwt != 1 ]]; then echo "JWT_SECRET=$(openssl rand -hex 32)"; fi
} >"$WORK/app.env"
if grep -q '^JWT_SECRET=' "$WORK/live.env" 2>/dev/null; then
  ok "Settings copied: sign-ins, time zone and email carry over"
else
  warn "JWT_SECRET wasn't copied, so everyone will have to sign in again."
fi
if [[ $APP_SOURCE == git && -n $GITHUB_TOKEN ]]; then
  printf 'AUTHORIZATION: basic %s\n' "$(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 -w0)" >"$WORK/git-auth"
fi

cat >"$WORK/docker-compose.yml" <<'EOF'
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

# Runs inside the new container, one phase at a time.
cat >"$WORK/setup.sh" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
D=/opt/mileage-tracker
export DEBIAN_FRONTEND=noninteractive
cd "$D"
case $1 in
  docker)
    apt-get update -q
    apt-get install -y -q ca-certificates curl gnupg git
    install -m 0755 -d /etc/apt/keyrings
    . /etc/os-release
    curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" \
      >/etc/apt/sources.list.d/docker.list
    apt-get update -q
    apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin
    systemctl enable --now docker ;;
  image)
    id=$(gunzip -c restore/image.tar.gz | docker load | sed -n 's/^Loaded image ID: //p' | tail -n 1)
    [[ -n $id ]] || { echo "The image did not load." >&2; exit 1; }
    docker tag "$id" mileage-tracker:local
    rm -f restore/image.tar.gz ;;
  build)  # $2 repo, $3 branch, $4 Postgres major
    rm -rf src
    if [[ -f restore/git-auth ]]; then
      # Given to git through the environment: not in the command line, and not saved in src/.git.
      export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader
      GIT_CONFIG_VALUE_0=$(cat restore/git-auth); export GIT_CONFIG_VALUE_0
    fi
    git clone --depth 1 --branch "$3" "$2" src
    rm -f restore/git-auth
    docker build -t mileage-tracker:local --build-arg "PG_CLIENT_VERSION=$4" src ;;
  db)
    docker compose up -d --wait db ;;
  restore)
    set -a; . ./.env; set +a
    docker compose run --rm --no-deps -T app \
      pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction \
      --dbname "postgresql://mileage:${POSTGRES_PASSWORD}@db:5432/mileage" <restore/mileage.dump
    rm -f restore/mileage.dump
    # This is a new server. Settings saved on the old one's Site settings that are about that server
    # come out: its address, its S3 bucket and keys (or this copy could delete the old one's backups),
    # and maintenance mode (often on while moving). The backup history lists the old server's files, so
    # it goes too. Email settings and everything else stay.
    docker compose exec -T db psql -U mileage -d mileage -v ON_ERROR_STOP=1 -q -c '
      DO $$ BEGIN
        IF to_regclass($t$site_settings$t$) IS NOT NULL THEN
          DELETE FROM site_settings WHERE key IN ($k$APP_URL$k$, $k$BACKUP_TARGET$k$, $k$S3_BUCKET$k$, $k$S3_REGION$k$,
            $k$S3_ENDPOINT$k$, $k$S3_PREFIX$k$, $k$S3_FORCE_PATH_STYLE$k$, $k$S3_SSE$k$, $k$AWS_ACCESS_KEY_ID$k$,
            $k$AWS_SECRET_ACCESS_KEY$k$, $k$MAINTENANCE_MODE$k$, $k$MAINTENANCE_MESSAGE$k$);
        END IF;
      END $$;
      DELETE FROM backups;' ;;
  app)  # $2 port
    docker compose up -d app
    for i in $(seq 1 60); do
      if curl -fsS "http://127.0.0.1:$2/api/health"; then echo; break; fi
      [[ $i == 60 ]] && { echo "The app did not start. See: docker compose -f $D/docker-compose.yml logs app" >&2; exit 1; }
      sleep 2
    done
    docker compose exec -T db psql -U mileage -d mileage -tA -F ' ' -c \
      "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM trips), (SELECT count(*) FROM fuel_purchases)" >restore/counts ;;
esac
EOF

# ── 5. Create the container ──
step "Creating container $CTID"
pveam update >>"$LOG" 2>&1 || warn "Could not refresh the template list; using what is known."
TEMPLATE=$(pveam available --section system | awk '{print $2}' | grep -E '^debian-1[23]-standard_.*_amd64\.tar\.(zst|gz|xz)$' | sort -V | tail -n 1)
[[ -n $TEMPLATE ]] || die "No Debian 12 or 13 template is available (pveam available --section system)."
if pveam list "$TEMPLATE_STORAGE" | grep -q "$TEMPLATE"; then
  ok "Template $TEMPLATE"
else
  run "Downloading $TEMPLATE" pveam download "$TEMPLATE_STORAGE" "$TEMPLATE"
fi
run "Creating the container" pct create "$CTID" "$TEMPLATE_STORAGE:vztmpl/$TEMPLATE" \
  --hostname "$CT_HOSTNAME" --cores "$CORES" --memory "$MEMORY" --swap 512 \
  --rootfs "$STORAGE:$DISK" --net0 "$NET" --unprivileged 1 --features nesting=1,keyctl=1 \
  --onboot 1 --tags mileage-tracker --description "Mileage Tracker, restored from Dokploy. Files in /opt/mileage-tracker."
CREATED_CT=$CTID
wait_online() {
  pct start "$CTID"
  for i in $(seq 1 30); do
    pct exec "$CTID" -- getent hosts deb.debian.org >/dev/null 2>&1 && return 0
    sleep 2
  done
  echo "Container $CTID has no network. Check the bridge, IP and gateway."; return 1
}
run "Starting it and waiting for the network" wait_online
push_files() {
  pct exec "$CTID" -- mkdir -p /opt/mileage-tracker/restore
  pct exec "$CTID" -- chmod 700 /opt/mileage-tracker
  pct push "$CTID" "$WORK/app.env" /opt/mileage-tracker/.env --perms 600
  pct push "$CTID" "$WORK/docker-compose.yml" /opt/mileage-tracker/docker-compose.yml
  pct push "$CTID" "$WORK/setup.sh" /opt/mileage-tracker/restore/setup.sh --perms 700
  pct push "$CTID" "$DUMP" /opt/mileage-tracker/restore/mileage.dump --perms 600
  if [[ -f $WORK/image.tar.gz ]]; then pct push "$CTID" "$WORK/image.tar.gz" /opt/mileage-tracker/restore/image.tar.gz; fi
  if [[ -f $WORK/git-auth ]]; then pct push "$CTID" "$WORK/git-auth" /opt/mileage-tracker/restore/git-auth --perms 600; fi
}
run "Copying the backup and settings in" push_files

# ── 6. Install and restore ──
step "Installing Mileage Tracker"
in_ct() { pct exec "$CTID" -- bash /opt/mileage-tracker/restore/setup.sh "$@"; }
run "Installing Docker" in_ct docker
if [[ $APP_SOURCE == image ]]; then
  run "Loading the app image" in_ct image
else
  run "Building the app from $BRANCH (a few minutes)" in_ct build "$REPO" "$BRANCH" "$PG_MAJOR"
fi
run "Starting Postgres $PG_MAJOR" in_ct db
run "Restoring the backup" in_ct restore
run "Starting the app" in_ct app "$APP_PORT"
if [[ $UPDATER == yes ]]; then run "Installing the updater" install_updater "$CTID"; add_deploy_key "$CTID"; fi
pct exec "$CTID" -- rm -f /opt/mileage-tracker/restore/git-auth

read -r n_users n_trips n_fuel < <(pct exec "$CTID" -- cat /opt/mileage-tracker/restore/counts)
VERSION=$(pct exec "$CTID" -- curl -fsS "http://127.0.0.1:$APP_PORT/api/health" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
CT_IP=$(pct exec "$CTID" -- hostname -I | awk '{print $1}')
CREATED_CT=''
rm -f "$LOG"

box "Done: Mileage Tracker ${VERSION:-} is running in container $CTID" \
    "" \
    "  Open      http://$CT_IP:$APP_PORT" \
    "  Restored  $n_users users, $n_trips journeys, $n_fuel fuel purchases"
cat <<EOF

  ${B}Next${N}
  • Everyone signs in with their usual password and two-step codes.
  • Phones need HTTPS to install the app and work offline. Put it behind a proxy or
    tunnel with a domain, then set APP_URL and TRUST_PROXY=true in
    /opt/mileage-tracker/.env and run:
      ${D}pct exec $CTID -- docker compose -f /opt/mileage-tracker/docker-compose.yml up -d${N}
  • Backups go to the container's own "backups" volume. S3 was not copied, on purpose:
    if this copy replaces the Dokploy one, set S3 on Settings, Site settings only after the
    old installation is switched off, so the two never delete each other's backups.
  • Claude sessions connected to the live address keep talking to the live installation.
  • Logs: ${D}pct exec $CTID -- docker compose -f /opt/mileage-tracker/docker-compose.yml logs -f app${N}

EOF
