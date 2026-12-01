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
// curl: the running app's /api/health, or nothing when the running version doesn't start.
fs.writeFileSync(path.join(STUBS, 'curl'), `#!/usr/bin/env bash
v=$(cat ${D}/running 2>/dev/null)
[[ -z $v || $v == *nostart* ]] && exit 7
printf '{"status":"ok","version":"%s"}' "$v"
`, { mode: 0o755 });

const env = {
  ...process.env,
  PATH: `${STUBS}:${process.env.PATH}`,
  MU_APP: APP, MU_STATE: STATE, MU_BIN: path.join(root, 'mileage-update'), MU_LOCK: path.join(root, 'lock'),
  MU_TOKEN_FILE: path.join(root, 'token'), MU_KEY_FILE: path.join(root, 'key'), MU_KNOWN_HOSTS: path.join(root, 'known_hosts'),
  MU_UNITS: path.join(root, 'units'), MU_WAIT_TRIES: '1', MU_KEEP_VERSIONS: '2',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
};
const mu = (...args) => execFileSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8' });
const git = (...args) => execFileSync('git', ['-C', ORIGIN, ...args], { env, encoding: 'utf8' }).trim();
const status = () => JSON.parse(fs.readFileSync(path.join(STATE, 'status.json'), 'utf8'));
const running = () => fs.readFileSync(path.join(D, 'running'), 'utf8').trim();
const request = (body) => { fs.writeFileSync(path.join(STATE, 'request'), body); mu('tick'); };
function release(version, { nostart = false } = {}) {
  fs.mkdirSync(path.join(ORIGIN, 'server'), { recursive: true });
  fs.writeFileSync(path.join(ORIGIN, 'server/package.json'), `{\n  "name": "s",\n  "version": "${version}"\n}\n`);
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
assert.equal(s.held, true, 'automatic updates leave the version gone back from alone');
assert.equal(s.available, true, 'but it can still be installed by hand');
assert.ok(fs.readdirSync(path.join(APP, 'pre-update')).some((f) => f.startsWith('before-going-to-1.0.0')), 'the database is backed up first');

// At the set time, automatic updates don't reinstall it.
const hhmm = new Date().toISOString().slice(11, 16);
fs.writeFileSync(path.join(STATE, 'config.env'), `UPDATE_MODE=auto\nUPDATE_TIME=${hhmm}\nUPDATE_BRANCH=main\n`);
mu('tick');
assert.equal(running(), '1.0.0', 'held');

// Forward again to the newer kept version.
request(`action=goback\ntag=${s.versions[0].tag}\nby=admin\n`);
assert.equal(running(), '1.1.0');
assert.equal(status().held, false);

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

fs.rmSync(root, { recursive: true, force: true });
console.log('updater: all checks passed');
