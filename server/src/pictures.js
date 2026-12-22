// The app's own public pictures (its logo and the screenshots on /welcome) in the network's media library at
// cdn.tavvi.app (knowledge-bank HUB_INTEGRATION.md section 8). A daily job uploads each one once, with
// POST /v1/media, and keeps the address it is given; until then the page uses this server's copy. The app's icons and
// manifest stay here, because the app has to open without a connection. Receipts and anything else people upload are
// private and never go there.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { query } from './db.js';
import { appKey, tavviApi, TavviApiError } from './tavviapi.js';

const CLIENT_DIR = path.resolve(process.env.CLIENT_DIR || 'public');
const META_KEY = 'pictures';
export const CDN_URL = (process.env.TAVVI_CDN_URL || 'https://cdn.tavvi.app').replace(/\/+$/, '');

export const PICTURES = {
  icon: { file: 'icon-512.png', alt: 'Mileage Tracker' },
  log: { file: 'welcome-log.png', alt: 'The Log screen, where a journey is entered' },
  journeys: { file: 'welcome-journeys.png', alt: 'The list of journeys' },
  report: { file: 'welcome-report.png', alt: 'A monthly claim report' },
};

const saved = async () => {
  const { rows } = await query('SELECT value FROM meta WHERE key=$1', [META_KEY]);
  try { return JSON.parse(rows[0]?.value || '{}'); } catch { return {}; }
};

/** Where each picture is: its cdn.tavvi.app address once uploaded, else this server's own. */
export async function pictureUrls() {
  const done = await saved();
  return Object.fromEntries(Object.entries(PICTURES).map(([name, p]) => [name, done[name]?.url || `/${p.file}`]));
}

/** Upload every picture that isn't there yet or has changed since. Returns what happened, for the job's result. */
export async function uploadPictures() {
  if (!appKey()) return 'The app key is not set';
  const done = await saved();
  let sent = 0;
  for (const [name, p] of Object.entries(PICTURES)) {
    const data = await fs.readFile(path.join(CLIENT_DIR, p.file)).catch(() => null);
    if (!data) continue;
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    if (done[name]?.hash === hash) continue;
    const form = new FormData();
    form.set('file', new Blob([data], { type: 'image/png' }), p.file);
    form.set('name', p.file.replace(/\.png$/, ''));
    form.set('alt', p.alt);
    let answer;
    try {
      answer = await tavviApi('/media', { form, timeoutMs: 60000 });
    } catch (e) {
      // Pictures not switched on for this app, or the network can't be reached: the page keeps using its own copies.
      if (e instanceof TavviApiError) return `Not uploaded: ${e.message}`;
      throw e;
    }
    if (typeof answer?.url !== 'string' || !answer.url.startsWith(`${CDN_URL}/`)) return 'Not uploaded: the media library gave no cdn.tavvi.app address';
    done[name] = { url: answer.url, hash };
    await query('INSERT INTO meta (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [META_KEY, JSON.stringify(done)]);
    sent++;
  }
  return sent ? `${sent} uploaded` : 'Nothing new to upload';
}
