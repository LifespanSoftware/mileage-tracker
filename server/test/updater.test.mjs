// The updater script (scripts/proxmox/mileage-update.sh), run against stand-ins: a local git repository for
// GitHub, and small scripts for docker and curl that keep images as files and answer /api/health with the
// version of the image that is "running". Needs bash and git.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(here, '../../scripts/proxmox/mileage-update.sh');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mileage-updater-'));
const D = path.join(root, 'docker');
const APP = path.join(root, 'app');
const STATE = path.join(root, 'state');
const ORIGIN = path.join(root, 'origin');
const STUBS = path.join(root, 'bin');
for (const d of [D, `${D}/img`, APP, STATE, ORIGIN, STUBS]) fs.mkdirSync(d, { recursive: true });

// docker: images are files in $D/img holding a version; "compose up" copies :local to $D/running.
fs.writeFileSync(path.join(STUBS, 'docker'), `#!/usr/bin/env bash
D=${D}
[[ "$2" == prune ]] && { echo "$*" >>"$D/pruned"; exit 0; }
case "$1" in
  image) [[ -f "$D/img/$3" ]] ;;
  tag) cp "$D/img/$2" "$D/img/$3" ;;
  rmi) rm -f "$D/img/$2" ;;
  build)
    src=\${@: -1}
    cp "${STATE}/status.json" "$D/status-during-build.json"
    v=$(sed -n 's/.*"version": *"\\([^"]*\\)".*/\\1/p' "$src/server/package.json" | head -n1)
    if [[ -f $src/NOSTART ]]; then v="$v nostart"; fi
    echo "$v" >"$D/img/$3" ;;
  compose)
    case "$2" in
      up) cp "$D/img/mileage-tracker:local" "$D/running" ;;
      exec) echo DUMP ;;
    esac ;;
esac
`, { mode: 0o755 });
// curl: GitHub's check runs from $D/ci.json; otherwise the running app's /api/health, or nothing when the
// running version doesn't start.
fs.writeFileSync(path.join(STUBS, 'curl'), `#!/usr/bin/env bash
if [[ "$*" == *check-runs* ]]; then
  [[ "$*" == *api.test/repos/o/r/commits/* ]] || exit 22
  [[ -f ${D}/ci.json ]] && cat ${D}/ci.json && exit 0
  exit 22
fi
v=$(cat ${D}/running 2>/dev/null)
[[ -z $v || $v == *nostart* ]] && exit 7
f=$(cat ${D}/dbformat 2>/dev/null || echo 1)
printf '{"status":"ok","version":"%s","database":%s}' "$v" "$f"
`, { mode: 0o755 });

const env = {
  ...process.env,
  PATH: `${STUBS}:${process.env.PATH}`,
  MU_APP: APP, MU_STATE: STATE, MU_BIN: path.join(root, 'mileage-update'), MU_LOCK: path.join(root, 'lock'),
  MU_TOKEN_FILE: path.join(root, 'token'), MU_KEY_FILE: path.join(root, 'key'), MU_KNOWN_HOSTS: path.join(root, 'known_hosts'),
  MU_UNITS: path.join(root, 'units'), MU_WAIT_TRIES: '1', MU_KEEP_VERSIONS: '2',
  MU_GITHUB_API: 'https://api.test', MU_GITHUB_SLUG: 'o/r', MU_MIN_FREE_KB: '1', MU_NOW: '12:00',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
};
const mu = (...args) => execFileSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8' });
const muAt = (now, ...args) => execFileSync('bash', [SCRIPT, ...args], { env: { ...env, MU_NOW: now }, encoding: 'utf8' });
// What the app tells the updater: when, and each reason to wait.
const ready = (reasons = [], at = Date.now()) => fs.writeFileSync(path.join(STATE, 'ready.txt'), [`at=${Math.floor(at / 1000)}`, ...reasons.map((r) => `wait=${r}`)].join('\n') + '\n');
const ci = (state) => fs.writeFileSync(path.join(D, 'ci.json'), JSON.stringify({ total_count: 2, check_runs: [
  { name: 'Client unit tests and build', status: 'completed', conclusion: 'success' },
  { name: 'Server API tests', status: state === 'pending' ? 'in_progress' : 'completed', conclusion: state === 'pending' ? null : state === 'failed' ? 'failure' : 'success' },
] }));
const git = (...args) => execFileSync('git', ['-C', ORIGIN, ...args], { env, encoding: 'utf8' }).trim();
const status = () => JSON.parse(fs.readFileSync(path.join(STATE, 'status.json'), 'utf8'));
const running = () => fs.readFileSync(path.join(D, 'running'), 'utf8').trim();
const request = (body) => { fs.writeFileSync(path.join(STATE, 'request'), body); mu('tick'); };
function release(version, { nostart = false, dbFormat } = {}) {
  fs.mkdirSync(path.join(ORIGIN, 'server'), { recursive: true });
  fs.writeFileSync(path.join(ORIGIN, 'server/package.json'), `{\n  "name": "s",\n  "version": "${version}"${dbFormat ? `,\n  "databaseFormat": ${dbFormat}` : ''}\n}\n`);
  if (nostart) fs.writeFileSync(path.join(ORIGIN, 'NOSTART'), '');
  else fs.rmSync(path.join(ORIGIN, 'NOSTART'), { force: true });
  git('add', '-A');
  git('commit', '-qm', version);
  return git('rev-parse', 'HEAD');
}

// The installation: version 1.0.0 running, built before the updater kept versions.
fs.writeFileSync(path.join(APP, '.env'), 'APP_PORT=3000\n');
fs.writeFileSync(path.join(D, 'img', 'mileage-tracker:local'), '1.0.0\n');
fs.copyFileSync(path.join(D, 'img', 'mileage-tracker:local'), path.join(D, 'running'));
git('init', '-q', '-b', 'main');
release('1.0.0');
fs.writeFileSync(path.join(STATE, '.repo'), `file://${ORIGIN}`);

// Automatic updates are on when nothing has been chosen.
const sha11 = release('1.1.0');
mu('check');
let s = status();
assert.equal(s.mode, 'auto', 'automatic updates are on by default');
assert.equal(s.available, true);
assert.equal(s.latest.version, '1.1.0');
assert.deepEqual(s.versions, [], 'nothing is kept before the first update');
assert.equal(s.progress, null);

// An update shows its steps while it runs, keeps the new version and the one it replaced.
request('action=install\nby=admin\n');
assert.equal(running(), '1.1.0');
const during = JSON.parse(fs.readFileSync(path.join(D, 'status-during-build.json'), 'utf8'));
assert.equal(during.state, 'installing');
assert.equal(during.progress.kind, 'update');
assert.equal(during.progress.target, '1.1.0');
assert.equal(during.progress.steps.length, 5);
assert.equal(during.progress.steps[during.progress.step], 'Building the new version', 'the step being done is shown');
s = status();
assert.equal(s.state, 'idle');
assert.equal(s.progress, null, 'no steps once it has finished');
assert.equal(s.lastUpdate.ok, true);
assert.equal(s.lastUpdate.message, 'Updated to 1.1.0');
assert.deepEqual(s.versions.map((v) => [v.version, v.current]), [['1.1.0', true], ['1.0.0', false]]);
assert.equal(s.versions[0].sha, sha11);
assert.ok(fs.existsSync(path.join(D, 'img', `mileage-tracker:${s.versions[1].tag}`)), 'the old version is kept as an image');

// Go back to this version.
const old = s.versions[1].tag;
request(`action=goback\ntag=${old}\nby=admin\n`);
s = status();
assert.equal(running(), '1.0.0', 'went back');
assert.equal(s.lastUpdate.ok, true);
assert.match(s.lastUpdate.message, /^Now running 1\.0\.0/);
assert.equal(s.versions.find((v) => v.current).version, '1.0.0');
assert.equal(s.held, true, 'going back holds automatic updates');
assert.equal(s.hold.to, '1.0.0');
assert.equal(s.hold.from, '1.1.0');
assert.equal(s.hold.by, 'admin');
assert.match(s.lastUpdate.message, /held until you resume them/);
assert.equal(s.available, true, 'but it can still be installed by hand');
assert.ok(fs.readdirSync(path.join(APP, 'pre-update')).some((f) => f.startsWith('before-going-to-1.0.0')), 'the database is backed up first');

// In the window at a safe moment, automatic updates still don't reinstall it.
fs.writeFileSync(path.join(STATE, 'config.env'), 'UPDATE_MODE=auto\nUPDATE_TIME=03:30\nUPDATE_BRANCH=main\n');
ci('passed');
ready();
muAt('04:00', 'tick');
assert.equal(running(), '1.0.0', 'held');

// Forward again to the newer kept version.
request(`action=goback\ntag=${s.versions[0].tag}\nby=admin\n`);
assert.equal(running(), '1.1.0');
assert.equal(status().held, false, 'going forward to the newest version needs no hold');
assert.equal(status().hold, null);

// A version that doesn't start: back to the one that was running, and not kept.
release('1.2.0', { nostart: true });
mu('check');
request('action=install\nby=admin\n');
s = status();
assert.equal(running(), '1.1.0', 'went back by itself');
assert.equal(s.lastUpdate.ok, false);
assert.match(s.lastUpdate.message, /^Version 1\.2\.0 didn't start/);
assert.ok(!s.versions.some((v) => v.version === '1.2.0'), "a version that didn't start isn't kept");
assert.equal(fs.readdirSync(path.join(D, 'img')).filter((f) => f.startsWith('mileage-tracker:keep-')).length, 2);

// Only the newest few are kept (two here, as well as the running one), and their images go with them.
release('1.3.0');
mu('check');
request('action=install\nby=admin\n');
release('1.4.0');
mu('check');
request('action=install\nby=admin\n');
s = status();
assert.equal(running(), '1.4.0');
assert.deepEqual(s.versions.map((v) => v.version), ['1.4.0', '1.3.0', '1.1.0']);
assert.ok(!fs.existsSync(path.join(D, 'img', `mileage-tracker:${old}`)), "a version no longer kept has its image deleted");

// A version that isn't kept can't be gone to.
request('action=goback\ntag=keep-nonsense\nby=admin\n');
s = status();
assert.equal(running(), '1.4.0');
assert.equal(s.lastUpdate.ok, false);
assert.match(s.lastUpdate.message, /isn't kept/);
assert.match(mu('versions'), /1\.4\.0.*\(running\)/);

// ── Waits for a safe moment ──
ci('pending');
release('1.5.0');
mu('check');
s = status();
assert.equal(s.ci.state, 'pending', "GitHub's checks are looked at when a new version is found");
assert.deepEqual(s.window, { from: '03:30', until: '05:30' }, 'the window ends two hours after it starts unless set');
ready();
muAt('02:00', 'tick');
assert.equal(running(), '1.4.0', 'not before the window');
assert.equal(status().autoWait, null);

ready(['Database backup is running.']);
muAt('04:00', 'tick');
s = status();
assert.equal(running(), '1.4.0', 'not while the app says something is running');
assert.deepEqual(s.autoWait.reasons, ['Database backup is running.', "GitHub's checks on the new version are still running."]);
assert.equal(s.autoWait.version, '1.5.0');

ready();
muAt('04:02', 'tick');
assert.equal(running(), '1.4.0', 'nor while the checks are running');
assert.deepEqual(status().autoWait.reasons, ["GitHub's checks on the new version are still running."]);

ci('passed');
ready([], Date.now() - 600e3);
muAt('04:04', 'tick');
assert.equal(running(), '1.4.0', "nor when the app hasn't said what it's doing lately");
assert.match(status().autoWait.reasons[0], /isn't saying what it's doing/);

ready();
execFileSync('bash', [SCRIPT, 'tick'], { env: { ...env, MU_NOW: '04:06', MU_MIN_FREE_KB: String(1024 ** 4) }, encoding: 'utf8' });
assert.equal(running(), '1.4.0', 'nor without room on the disk');
assert.match(status().autoWait.reasons[0], /Not enough room on the disk/);
const pruned = () => fs.readFileSync(path.join(D, 'pruned'), 'utf8').trim().split('\n');
assert.deepEqual(pruned().slice(-2), ['builder prune -af', 'image prune -f'], "short of room, Docker's leftovers are cleared first");
const cleanedSoFar = pruned().length;
execFileSync('bash', [SCRIPT, 'tick'], { env: { ...env, MU_NOW: '04:07', MU_MIN_FREE_KB: String(1024 ** 4) }, encoding: 'utf8' });
assert.equal(pruned().length, cleanedSoFar, 'once for each new version, not on every try');

muAt('04:08', 'tick');
s = status();
assert.equal(running(), '1.5.0', 'at a safe moment in the window it installs');
assert.equal(s.lastUpdate.by, 'automatic update');
assert.equal(s.autoWait, null, 'and stops waiting');
assert.equal(pruned().length, cleanedSoFar + 2, 'and clears what the build left behind');

ci('failed');
release('1.6.0');
mu('check');
ready();
muAt('04:10', 'tick');
s = status();
assert.equal(s.ci.state, 'failed');
assert.equal(running(), '1.5.0', "a version whose checks failed doesn't install itself");
assert.match(s.autoWait.reasons[0], /checks failed/);
request('action=install\nby=admin\n');
assert.equal(running(), '1.6.0', 'but can be installed by hand');
release('1.6.1');
mu('check');
assert.equal(status().ci.state, 'failed');
ci('passed');
ready();
muAt('04:12', 'tick');
assert.equal(running(), '1.6.1', 'and installs itself once the failed check has been run again and passed');

// ── Going back holds automatic updates until resumed, even when a newer version comes out ──
s = status();
request(`action=goback\ntag=${s.versions.find((v) => v.version === '1.5.0').tag}\nby=admin\n`);
assert.equal(running(), '1.5.0');
ci('passed');
release('1.7.0');
mu('check');
ready();
muAt('04:12', 'tick');
s = status();
assert.equal(running(), '1.5.0', 'held: a newer version does not install by itself');
assert.equal(s.held, true);
assert.equal(s.autoWait, null);
request('action=resume\nby=admin\n');
s = status();
assert.equal(s.held, false, 'resumed');
assert.equal(s.lastUpdate.message, 'Automatic updates resumed.');
ready();
muAt('04:14', 'tick');
assert.equal(running(), '1.7.0', 'once resumed, it installs at a safe moment');

// ── A version that can't read the database as it is now is refused ──
release('1.8.0', { dbFormat: 2 });
mu('check');
request('action=install\nby=admin\n');
fs.writeFileSync(path.join(D, 'dbformat'), '2'); // the new version raised the database's format
mu('check');
s = status();
assert.equal(s.versions[0].database, 2, "the version's database format is kept with it");
assert.equal(s.database, 2);
request(`action=goback\ntag=${s.versions.find((v) => v.version === '1.7.0').tag}\nby=admin\n`);
s = status();
assert.equal(running(), '1.8.0', 'not gone back');
assert.equal(s.lastUpdate.ok, false);
assert.match(s.lastUpdate.message, /can't read the database/);
assert.equal(s.held, false, 'nothing is held when nothing changed');
assert.match(mu('resume'), /on again/);

// A window can run past midnight.
fs.writeFileSync(path.join(STATE, 'config.env'), 'UPDATE_MODE=auto\nUPDATE_TIME=23:00\nUPDATE_UNTIL=01:00\nUPDATE_BRANCH=main\n');
assert.match(muAt('00:30', 'safe'), /window 23:00 to 01:00, open now/);
assert.match(muAt('01:30', 'safe'), /closed now/);
assert.match(muAt('23:30', 'safe'), /^A safe moment/);
ready(['Maintenance mode is on.']);
assert.match(muAt('23:30', 'safe'), /Not a safe moment.*\n {2}- Maintenance mode is on\./);

fs.rmSync(root, { recursive: true, force: true });
console.log('updater: all checks passed');
