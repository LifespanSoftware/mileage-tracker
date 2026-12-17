// Updates, for an installation with the updater (scripts/proxmox/mileage-update.sh) on its container. The
// app can't rebuild itself, so it shares a folder with the updater (/updates here): it writes the update
// settings and requests (Check now, Update now), and reads back what the updater found and did. Without
// that folder (Dokploy, plain docker compose, Node) the app can't update itself: it checks GitHub for the
// newest version on its own and says how to update the way it was installed.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './http.js';
import { setting, onSettingsChange } from './settings.js';
import { databaseFormat } from './db.js';
import { parseChangelog } from './changelog.js';

const DIR = process.env.UPDATE_DIR || '/updates';
const RUNNING = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
export const updaterPresent = () => fs.existsSync(path.join(DIR, 'status.json'));

/** Copy the update settings from Site settings to where the updater reads them. */
function updateSettings() {
  const clean = (v, re, d) => (re.test(String(v ?? '')) ? String(v) : d);
  const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
  return {
    mode: clean(setting('UPDATE_MODE'), /^(off|notify|auto)$/, 'auto'),
    time: clean(setting('UPDATE_TIME'), TIME, '03:30'),
    until: clean(setting('UPDATE_UNTIL'), TIME, ''),
    branch: clean(setting('UPDATE_BRANCH'), /^[A-Za-z0-9._/-]+$/, 'main'),
  };
}

/** The end of the automatic update window: UPDATE_UNTIL, or two hours after the start (as the updater does). */
function untilTime({ time, until }) {
  if (until && until !== time) return until;
  const [h, m] = time.split(':').map(Number);
  return `${String((h + 2) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// One write at a time per file: two at once share the temporary file, and the older content could land last.
let configChain = Promise.resolve();
export function writeUpdateConfig() {
  configChain = configChain.then(writeConfigNow);
  return configChain;
}
async function writeConfigNow() {
  if (!fs.existsSync(DIR)) return;
  const u = updateSettings();
  const body = [`UPDATE_MODE=${u.mode}`, `UPDATE_TIME=${u.time}`, `UPDATE_UNTIL=${u.until}`, `UPDATE_BRANCH=${u.branch}`].join('\n');
  try {
    await fsp.writeFile(path.join(DIR, '.config.tmp'), `${body}\n`);
    await fsp.rename(path.join(DIR, '.config.tmp'), path.join(DIR, 'config.env'));
  } catch (e) {
    console.error('Could not write the update settings:', e.message);
  }
}
onSettingsChange(() => Promise.all([writeUpdateConfig(), writeReady()]));

// ── A safe moment for an automatic update ──
// The updater installs by itself only when the app says nothing is going on. The app writes that to ready.txt
// every minute (and the updater treats a file older than five minutes as the app not answering).

const QUIET_MINUTES = 15;
let lastUse = 0;
// Requests that aren't someone using the app: reading the update status, reporting errors, a sync with nothing in it.
const NOT_USE = [/^\/api\/admin\/updates/, /^\/api\/errors$/, /^\/api\/health$/];
/** Called for each API request: a change made by someone counts as using the app. */
export function noteUse(method, pathname, body) {
  if (method === 'GET' || method === 'HEAD' || NOT_USE.some((re) => re.test(pathname))) return;
  if (pathname === '/api/sync' && !['trips', 'rates', 'fuel', 'vehicles'].some((k) => body?.[k]?.length) && !body?.periodSettings) return;
  lastUse = Date.now();
}

/** Each reason not to update right now, from what the app knows. Empty when it's a safe moment. */
export async function waitReasons() {
  const reasons = [];
  const [{ runningJobs }, { backupBusy }, { maintenanceOn }, { query }] = await Promise.all([
    import('./jobs.js'), import('./backup.js'), import('./settings.js'), import('./db.js')]);
  for (const name of runningJobs()) reasons.push(`${name} is running.`);
  if (backupBusy() && !runningJobs().length) reasons.push('A backup or restore is running.');
  const ago = Math.floor((Date.now() - lastUse) / 60000);
  if (lastUse && ago < QUIET_MINUTES) reasons.push(`Someone changed something ${ago ? `${ago} minute${ago === 1 ? '' : 's'} ago` : 'just now'}; it waits until nobody has for ${QUIET_MINUTES} minutes.`);
  if (maintenanceOn()) reasons.push('Maintenance mode is on.');
  const { rows: [b] } = await query('SELECT status FROM backups ORDER BY created_at DESC LIMIT 1');
  if (b && b.status !== 'ok') reasons.push('The last backup failed: fix that first, so there is a good backup from before the update.');
  return reasons;
}

/** Tell the updater whether now is a safe moment. */
let readyChain = Promise.resolve();
export function writeReady() {
  readyChain = readyChain.then(writeReadyNow);
  return readyChain;
}
async function writeReadyNow() {
  if (!fs.existsSync(DIR)) return;
  try {
    const reasons = await waitReasons();
    const body = [`at=${Math.floor(Date.now() / 1000)}`, ...reasons.map((r) => `wait=${r.replace(/[\r\n]+/g, ' ')}`)].join('\n');
    await fsp.writeFile(path.join(DIR, '.ready.tmp'), `${body}\n`);
    await fsp.rename(path.join(DIR, '.ready.tmp'), path.join(DIR, 'ready.txt'));
  } catch (e) {
    console.error('Could not tell the updater whether it is safe to update:', e.message);
  }
}
export function startReady() {
  if (!fs.existsSync(DIR)) return;
  writeReady();
  setInterval(writeReady, 60 * 1000).unref();
}

/** What the updater last reported, the end of the update log, and whether a request is waiting. */
// ───────── Without the updater ─────────

/**
 * How this copy was installed: 'updater' (a Proxmox container with the updater), 'dokploy', 'docker' or 'node'.
 * INSTALL_KIND says so (the compose files set it); otherwise a Docker container counts as 'docker'.
 */
export function installKind() {
  if (updaterPresent()) return 'updater';
  const k = String(process.env.INSTALL_KIND || '').toLowerCase();
  if (['dokploy', 'docker', 'node'].includes(k)) return k;
  return fs.existsSync('/.dockerenv') ? 'docker' : 'node';
}

/** One sentence on how to update this kind of installation, for alerts and the Claude connector. */
export function howToUpdate(kind = installKind()) {
  return {
    dokploy: 'In Dokploy, open this app and press Deploy: it fetches the newest version from GitHub and rebuilds it.',
    docker: "On the server, in the app's folder: git pull, then docker compose up -d --build.",
    node: 'On the server: git pull, rebuild the client (npm run build in client/, copied to server/public), then restart the server.',
  }[kind] || '';
}

const REPO = process.env.UPDATE_REPO || 'LifespanSoftware/mileage-tracker';
const CHECK_EVERY = 6 * 60 * 60 * 1000;
let remote = { version: '', checkedAt: '', error: '' };
let checking = null;

const newer = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

/** Ask GitHub for the newest version (the version in package.json on the update branch). */
async function checkGitHub() {
  const branch = /^[A-Za-z0-9._/-]+$/.test(setting('UPDATE_BRANCH') || '') ? setting('UPDATE_BRANCH') : 'main';
  const url = process.env.UPDATE_CHECK_URL || `https://raw.githubusercontent.com/${REPO}/${branch}/package.json`;
  const checkedAt = new Date().toISOString();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'user-agent': 'mileage-tracker' } });
    if (!r.ok) throw new Error(r.status === 404 ? "GitHub didn't find it (a private repository can't be checked from here)" : `GitHub answered ${r.status}`);
    const version = String((await r.json()).version || '');
    if (!/^\d+\.\d+\.\d+/.test(version)) throw new Error("GitHub's package.json has no version");
    remote = { version, checkedAt, error: '' };
  } catch (e) {
    remote = { ...remote, checkedAt, error: `Couldn't check GitHub: ${e.name === 'TimeoutError' ? 'no answer' : e.message}` };
  }
}

/**
 * The first line of what's new in `version`, from its CHANGELOG.md entry (not its Try it list), at most 140
 * characters, for the update-available bar. Empty when the entry has nothing or isn't there.
 */
export function whatsNewIn(md, version) {
  const entry = parseChangelog(md).find((v) => v.version === version);
  const item = entry?.sections.find((sec) => !/^try it$/i.test(sec.title) && sec.items.length)?.items[0] || '';
  const plain = item.replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim();
  return plain.length > 140 ? `${plain.slice(0, 137)}…` : plain;
}

// What's new in the newest version, read once per version from CHANGELOG.md beside the package.json checked.
let news = { version: '', text: '', fetching: null };
function changelogUrl() {
  if (process.env.UPDATE_CHECK_URL === 'off') return '';
  const branch = /^[A-Za-z0-9._/-]+$/.test(setting('UPDATE_BRANCH') || '') ? setting('UPDATE_BRANCH') : 'main';
  const base = process.env.UPDATE_CHECK_URL || `https://raw.githubusercontent.com/${REPO}/${branch}/package.json`;
  return base.replace(/package\.json(\?.*)?$/, 'CHANGELOG.md');
}
/** The line for `version` if it has been read; otherwise starts reading it and answers '' this time. */
export function whatsNew(version) {
  if (!version) return '';
  if (news.version === version) return news.text;
  const url = changelogUrl();
  if (!url || news.fetching === version) return '';
  news = { ...news, fetching: version };
  fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'user-agent': 'mileage-tracker' } })
    .then((r) => (r.ok ? r.text() : ''))
    .then((md) => { news = { version, text: whatsNewIn(md, version), fetching: null }; })
    .catch(() => { news = { ...news, fetching: null }; });
  return '';
}

/** Check GitHub if it's time (every six hours), or now. Resolves when the check is done. */
export function checkForUpdate(force = false) {
  if (updaterPresent() || process.env.UPDATE_CHECK_URL === 'off') return Promise.resolve();
  if (!checking && (force || !remote.checkedAt || Date.now() - Date.parse(remote.checkedAt) > CHECK_EVERY)) {
    checking = checkGitHub().finally(() => { checking = null; });
  }
  return checking || Promise.resolve();
}

function manualStatus() {
  checkForUpdate();
  const kind = installKind();
  return {
    present: false, kind, howTo: howToUpdate(kind), repo: REPO, state: checking ? 'checking' : 'idle',
    current: { version: RUNNING },
    latest: { version: remote.version, checkedAt: remote.checkedAt, error: remote.error },
    available: !!remote.version && newer(remote.version, RUNNING),
    whatsNew: remote.version && newer(remote.version, RUNNING) ? whatsNew(remote.version) : '',
  };
}

export async function updateStatus() {
  if (!updaterPresent()) return manualStatus();
  let status = {};
  try { status = JSON.parse(await fsp.readFile(path.join(DIR, 'status.json'), 'utf8')); } catch { status = {}; }
  let log = '';
  try { log = (await fsp.readFile(path.join(DIR, 'update.log'), 'utf8')).split('\n').slice(-40).join('\n'); } catch { /* none yet */ }
  let waiting = null;
  try {
    const st = await fsp.stat(path.join(DIR, 'request'));
    waiting = { since: st.mtime, stale: Date.now() - st.mtimeMs > 6 * 60 * 1000 };
  } catch { /* no request */ }
  // The updater writes its status at least every two minutes.
  const quiet = status.updatedAt && Date.now() - Date.parse(status.updatedAt) > 15 * 60 * 1000;
  // Mode and window as saved, not as the updater last read them: a change shows at once.
  const saved = updateSettings();
  // Whether each kept version can read the database as it is now; a version kept before formats were recorded
  // is format 1. An updater before 5 doesn't hold updates after going back, only skips the version gone back from.
  const db = await databaseFormat().catch(() => 1);
  const versions = (status.versions || []).map((v) => ({ ...v, readsDatabase: (Number(v.database) || 1) >= db }));
  const hold = status.hold || null;
  const whatsNewLine = status.available && status.latest?.version ? whatsNew(status.latest.version) : '';
  return { present: true, repo: REPO, ...status, whatsNew: whatsNewLine, versions, hold, held: !!hold || !!status.held, canResume: !!hold, database: db, mode: saved.mode, time: saved.time, window: { from: saved.time, until: untilTime(saved) }, log, waiting, updaterQuiet: !!quiet || !!waiting?.stale, appWaitsFor: await waitReasons().catch(() => []) };
}

/**
 * Ask the updater to check, to install the newest version, to go back to a kept version (`tag`, from the
 * status's `versions`), or to resume automatic updates held after going back. Updaters from 4 on start the moment the request is written; older ones within two minutes.
 */
export async function requestUpdate(action, by, tag) {
  if (!updaterPresent()) {
    if (action === 'check') { await checkForUpdate(true); return { ok: true, checked: true }; }
    throw new HttpError(409, `This server can't update itself. ${howToUpdate()}`);
  }
  if (!['check', 'install', 'goback', 'resume'].includes(action)) throw new HttpError(400, 'action must be check, install, goback or resume');
  const s = await updateStatus();
  if (['checking', 'installing'].includes(s.state)) throw new HttpError(409, `The updater is already ${s.state === 'installing' ? 'updating' : 'checking'}`);
  if (s.waiting && !s.waiting.stale) throw new HttpError(409, 'The updater has already been asked to do something; wait for it to finish');
  if (action === 'resume' && !s.hold) throw new HttpError(409, "Automatic updates aren't held");
  // Updating or going back now restarts the app, so not in the middle of a backup or job.
  if (action === 'install' || action === 'goback') {
    const [{ runningJobs }, { backupBusy }] = await Promise.all([import('./jobs.js'), import('./backup.js')]);
    const busy = runningJobs();
    if (busy.length || backupBusy()) throw new HttpError(409, `${busy.length ? `${busy.join(' and ')} ${busy.length > 1 ? 'are' : 'is'}` : 'A backup or restore is'} running. Try again when it has finished.`);
  }
  let lines = `action=${action}\n`;
  if (action === 'goback') {
    const v = (s.versions || []).find((x) => x.tag === tag);
    if (!v) throw new HttpError(400, "That version isn't kept on the server");
    if (v.current) throw new HttpError(400, `Version ${v.version} is already running`);
    if (!v.readsDatabase) throw new HttpError(409, `Version ${v.version} can't read the database as it is now: a newer version changed it. Going back to it would break the app, so it isn't allowed.`);
    lines += `tag=${v.tag.replace(/[^\w.-]/g, '')}\n`;
  }
  await fsp.writeFile(path.join(DIR, '.request.tmp'), `${lines}by=${String(by).replace(/[^\w@.+ -]/g, '')}\n`);
  await fsp.rename(path.join(DIR, '.request.tmp'), path.join(DIR, 'request'));
  return { requested: action };
}
