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
export async function writeUpdateConfig() {
  if (!fs.existsSync(DIR)) return;
  const clean = (v, re, d) => (re.test(String(v ?? '')) ? String(v) : d);
  const body = [
    `UPDATE_MODE=${clean(setting('UPDATE_MODE'), /^(off|notify|auto)$/, 'notify')}`,
    `UPDATE_TIME=${clean(setting('UPDATE_TIME'), /^([01]\d|2[0-3]):[0-5]\d$/, '03:30')}`,
    `UPDATE_BRANCH=${clean(setting('UPDATE_BRANCH'), /^[A-Za-z0-9._/-]+$/, 'main')}`,
  ].join('\n');
  try {
    await fsp.writeFile(path.join(DIR, '.config.tmp'), `${body}\n`);
    await fsp.rename(path.join(DIR, '.config.tmp'), path.join(DIR, 'config.env'));
  } catch (e) {
    console.error('Could not write the update settings:', e.message);
  }
}
onSettingsChange(() => { writeUpdateConfig(); });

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
  return { present: true, ...status, log, waiting, updaterQuiet: !!quiet || !!waiting?.stale };
}

/** Ask the updater to check, or to install the newest version. It picks this up within two minutes. */
export async function requestUpdate(action, by) {
  if (!updaterPresent()) throw new HttpError(404, "This server doesn't have the updater. Update it the way it was installed (Dokploy redeploys, or rebuild the container).");
  if (!['check', 'install'].includes(action)) throw new HttpError(400, 'action must be check or install');
  const s = await updateStatus();
  if (['checking', 'installing'].includes(s.state)) throw new HttpError(409, `The updater is already ${s.state}`);
  await fsp.writeFile(path.join(DIR, '.request.tmp'), `action=${action}\nby=${String(by).replace(/[^\w@.+ -]/g, '')}\n`);
  await fsp.rename(path.join(DIR, '.request.tmp'), path.join(DIR, 'request'));
  return { requested: action };
}
