// Updates, for an installation with the updater (scripts/proxmox/mileage-update.sh) on its container. The
// app can't rebuild itself, so it shares a folder with the updater (/updates here): it writes the update
// settings and requests (Check now, Update now), and reads back what the updater found and did. Without
// that folder (Dokploy, plain docker compose) updates are done the way that host does them.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from './http.js';
import { setting, onSettingsChange } from './settings.js';

const DIR = process.env.UPDATE_DIR || '/updates';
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

export async function writeUpdateConfig() {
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
onSettingsChange(() => { writeUpdateConfig(); writeReady(); });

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
export async function writeReady() {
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
export async function updateStatus() {
  if (!updaterPresent()) return { present: false };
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
  return { present: true, ...status, mode: saved.mode, time: saved.time, window: { from: saved.time, until: untilTime(saved) }, log, waiting, updaterQuiet: !!quiet || !!waiting?.stale, appWaitsFor: await waitReasons().catch(() => []) };
}

/**
 * Ask the updater to check, to install the newest version, or to go back to a kept version (`tag`, from the
 * status's `versions`). Updaters from 4 on start the moment the request is written; older ones within two minutes.
 */
export async function requestUpdate(action, by, tag) {
  if (!updaterPresent()) throw new HttpError(404, "This server doesn't have the updater. Update it the way it was installed (Dokploy redeploys, or rebuild the container).");
  if (!['check', 'install', 'goback'].includes(action)) throw new HttpError(400, 'action must be check, install or goback');
  const s = await updateStatus();
  if (['checking', 'installing'].includes(s.state)) throw new HttpError(409, `The updater is already ${s.state === 'installing' ? 'updating' : 'checking'}`);
  if (s.waiting && !s.waiting.stale) throw new HttpError(409, 'The updater has already been asked to do something; wait for it to finish');
  // Updating or going back now restarts the app, so not in the middle of a backup or job.
  if (action !== 'check') {
    const [{ runningJobs }, { backupBusy }] = await Promise.all([import('./jobs.js'), import('./backup.js')]);
    const busy = runningJobs();
    if (busy.length || backupBusy()) throw new HttpError(409, `${busy.length ? `${busy.join(' and ')} ${busy.length > 1 ? 'are' : 'is'}` : 'A backup or restore is'} running. Try again when it has finished.`);
  }
  let lines = `action=${action}\n`;
  if (action === 'goback') {
    const v = (s.versions || []).find((x) => x.tag === tag);
    if (!v) throw new HttpError(400, "That version isn't kept on the server");
    if (v.current) throw new HttpError(400, `Version ${v.version} is already running`);
    lines += `tag=${v.tag.replace(/[^\w.-]/g, '')}\n`;
  }
  await fsp.writeFile(path.join(DIR, '.request.tmp'), `${lines}by=${String(by).replace(/[^\w@.+ -]/g, '')}\n`);
  await fsp.rename(path.join(DIR, '.request.tmp'), path.join(DIR, 'request'));
  return { requested: action };
}
