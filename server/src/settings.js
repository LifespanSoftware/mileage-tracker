// Site settings set by an admin in the app (Settings, Site settings): the site address, email, where
// backups go and the S3 keys, and maintenance mode. A value saved in the app wins over the environment
// variable of the same name; without one the environment variable is used, so existing installations
// keep working unchanged.
//
// Passwords and keys are stored encrypted (AES-256-GCM). The key comes from SETTINGS_KEY, or from
// JWT_SECRET when that isn't set. If it changes, saved secrets can no longer be read: they count as
// not set, the Status page says so, and they need entering again.
import crypto from 'node:crypto';
import { query } from './db.js';
import { HttpError } from './http.js';

const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const bool = (v) => (v === 'true' || v === 'false' ? null : 'must be true or false');

/** Currencies with 100 minor units (rates are held in pence or cents per mile). */
export const CURRENCY_CODES = ['GBP', 'EUR', 'USD', 'CAD', 'AUD', 'NZD', 'CHF'];
/** Who can sign themselves up: closed (nobody), invite (an admin adds people; the default), approval (anyone, an admin approves) or open. */
export const SIGNUP_MODES = ['closed', 'invite', 'approval', 'open'];
export const signupMode = () => (SIGNUP_MODES.includes(setting('SIGNUP_MODE')) ? setting('SIGNUP_MODE') : 'invite');
export const selfSignupOpen = () => ['approval', 'open'].includes(signupMode());
export const currency = () => (CURRENCY_CODES.includes(setting('CURRENCY')) ? setting('CURRENCY') : 'GBP');

/** Every setting the app page can change, with how to check it. */
export const FIELDS = {
  APP_URL: { check: (v) => (/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(v) ? null : 'must start with https:// (or http://)') },
  SMTP_HOST: { check: (v) => (/^[A-Za-z0-9.-]+$/.test(v) ? null : 'must be a host name, e.g. smtp.example.com') },
  SMTP_PORT: { check: (v) => (/^\d+$/.test(v) && Number(v) > 0 && Number(v) < 65536 ? null : 'must be a port number, e.g. 587') },
  SMTP_SECURE: { check: bool },
  SMTP_USER: {},
  SMTP_PASS: { secret: true },
  SMTP_FROM: {},
  DKIM_SELECTOR: { check: (v) => (/^[A-Za-z0-9._-]+$/.test(v) ? null : 'must be a DKIM selector name') },
  BACKUP_TARGET: { check: (v) => (v === 'both' || v.split(',').every((t) => ['local', 's3', 'smb'].includes(t.trim())) ? null : 'must be local, s3, smb or several of them separated by commas') },
  BACKUP_TIME: { check: (v) => (v === 'off' || TIME_RE.test(v) ? null : 'must be a time like 02:00, or off') },
  S3_BUCKET: { check: (v) => (/^[a-z0-9.-]{3,63}$/.test(v) ? null : 'must be a bucket name (3 to 63 lower-case letters, numbers, dots or dashes)') },
  S3_REGION: {},
  S3_ENDPOINT: { check: (v) => (/^https?:\/\/\S+$/.test(v) ? null : 'must start with https://') },
  S3_PREFIX: {},
  S3_FORCE_PATH_STYLE: { check: bool },
  S3_SSE: { check: (v) => (['AES256', 'aws:kms'].includes(v) ? null : 'must be AES256 or aws:kms') },
  AWS_ACCESS_KEY_ID: { secret: true },
  AWS_SECRET_ACCESS_KEY: { secret: true },
  SMB_SHARE: { check: (v) => (/^\/\/[^\s/"';]+\/[^\s/"';]+$/.test(v) ? null : 'must look like //server/share') },
  SMB_FOLDER: { check: (v) => (/^[^"';*?<>|:]*$/.test(v) ? null : "can't contain \" ' ; * ? < > | or :") },
  SMB_USER: { check: (v) => (/^[^\s"';]*$/.test(v) ? null : "can't contain spaces, quotes or ;") },
  SMB_PASSWORD: { secret: true, check: (v) => (/[\r\n]/.test(v) ? "can't contain line breaks" : null) },
  SMB_DOMAIN: { check: (v) => (/^[A-Za-z0-9.-]*$/.test(v) ? null : 'must be a domain or workgroup name') },
  SIGNUP_MODE: { check: (v) => (['closed', 'invite', 'approval', 'open'].includes(v) ? null : 'must be closed, invite, approval or open') },
  CURRENCY: { check: (v) => (CURRENCY_CODES.includes(v) ? null : `must be one of ${CURRENCY_CODES.join(', ')}`) },
  MAINTENANCE_MODE: { check: bool },
  MAINTENANCE_MESSAGE: {},
  UPDATE_MODE: { check: (v) => (['off', 'notify', 'auto'].includes(v) ? null : 'must be off, notify or auto') },
  UPDATE_TIME: { check: (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? null : 'must be a time like 03:30') },
  UPDATE_UNTIL: { check: (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? null : 'must be a time like 05:30') },
  UPDATE_BRANCH: { check: (v) => (/^[A-Za-z0-9._/-]+$/.test(v) ? null : 'must be a branch name') },
  ALERT_EMAIL: { check: (v) => (v.split(',').every((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.trim())) ? null : 'must be email addresses, separated by commas') },
  FLAG_RECEIPT_SCAN: { check: bool },
  FLAG_JOURNEY_IMPORT: { check: bool },
  FLAG_REPORT_ARCHIVE: { check: bool },
  FLAG_PASSWORD_RESET: { check: bool },
  FLAG_INVITES: { check: bool },
  FLAG_RECEIPT_AI: { check: bool },
  TAVVI_API_URL: { check: (v) => (/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(v) ? null : 'must start with https:// (or http://)') },
  TAVVI_APP_KEY: { secret: true, check: (v) => (/\s/.test(v) ? "can't contain spaces" : null) },
  TAVVI_CLIENT_ID: { check: (v) => (/^[A-Za-z0-9._-]{1,60}$/.test(v) ? null : "must be the app's name in Network Manager, Apps") },
  SIGN_IN_MODE: { check: (v) => (['local', 'both', 'tavvi'].includes(v) ? null : 'must be local, both or tavvi') },
  TAVVI_ADMIN_TWO_STEP: { check: bool },
};

/** How people sign in: with a password here (local, the default), either way (both), or with Tavvi.app only (tavvi). */
export function signInMode() {
  const ready = !!(setting('TAVVI_APP_KEY') && /^https?:\/\//.test(setting('APP_URL') || ''));
  return ready && ['both', 'tavvi'].includes(setting('SIGN_IN_MODE')) ? setting('SIGN_IN_MODE') : 'local';
}

// ── Feature flags: parts of the app an admin can switch off without a release. All on unless switched off. ──
export const FEATURES = {
  receiptScan: { key: 'FLAG_RECEIPT_SCAN', name: 'Read receipts with the camera', describe: 'On the fuel form, read the date, amount and litres from a photo of the receipt.' },
  journeyImport: { key: 'FLAG_JOURNEY_IMPORT', name: 'Import journeys', describe: 'The Import button on Journeys, for bringing in journeys from a CSV file.' },
  reportArchive: { key: 'FLAG_REPORT_ARCHIVE', name: 'Report archive', describe: 'Keeping past monthly report PDFs in the S3 bucket (Settings, Report archive).' },
  passwordReset: { key: 'FLAG_PASSWORD_RESET', name: '"Forgot your password?"', describe: 'Password reset by email from the sign-in screen. Also needs email set up.' },
  receiptAi: { key: 'FLAG_RECEIPT_AI', name: 'Read receipts with AI', describe: 'On the receipt review sheet, "Read it with AI" sends the photo to Claude through the Knowledge Bank. Also needs the Knowledge Bank set up on Site settings.' },
  invites: { key: 'FLAG_INVITES', name: 'Invite by email', describe: 'Adding people by emailing them a link to choose their own password. Also needs email set up.' },
};
export const feature = (name) => setting(FEATURES[name].key) !== 'false';
export const features = () => Object.fromEntries(Object.keys(FEATURES).map((n) => [n, feature(n)]));

function key() {
  const base = process.env.SETTINGS_KEY || process.env.JWT_SECRET || '';
  return Buffer.from(crypto.hkdfSync('sha256', base, 'mileage-tracker', 'site settings v1', 32));
}
export const keySource = () => (process.env.SETTINGS_KEY ? 'SETTINGS_KEY' : 'JWT_SECRET');

export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}
export function decrypt(stored) {
  const raw = Buffer.from(String(stored).replace(/^v1:/, ''), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

// Saved values, kept in memory so every read is instant. Loaded at start and after each save.
let saved = new Map();
let unreadable = [];
const listeners = new Set();
export const onSettingsChange = (fn) => listeners.add(fn);

export async function loadSettings() {
  const { rows } = await query('SELECT key, value, secret FROM site_settings');
  const next = new Map();
  const bad = [];
  for (const r of rows) {
    if (!r.secret) { next.set(r.key, r.value); continue; }
    try { next.set(r.key, decrypt(r.value)); } catch { bad.push(r.key); }
  }
  saved = next;
  unreadable = bad;
  // Wait for them (they write files the updater reads), so a saved setting is in place when the save answers.
  await Promise.all([...listeners].map(async (fn) => { try { await fn(); } catch (e) { console.error('A settings listener failed:', e.message); } }));
}

/** The value in use: saved in the app, else the environment variable, else undefined. */
export function setting(name) {
  return saved.has(name) ? saved.get(name) : process.env[name];
}
/** Whether something saved encrypted now can be read back (feature-checks.js). */
export const encryptionWorks = () => { const s = encrypt('check'); return !s.includes('check') && decrypt(s) === 'check'; };

export const unreadableSecrets = () => [...unreadable];

/** What the Site settings page shows. Secrets only say whether they are set, and where. */
export function describeSettings() {
  return Object.entries(FIELDS).map(([name, f]) => {
    const source = saved.has(name) ? 'app' : process.env[name] ? 'environment' : unreadable.includes(name) ? 'unreadable' : null;
    const value = setting(name) ?? '';
    return { name, secret: !!f.secret, source, value: f.secret ? '' : value, set: !!value || source === 'unreadable' };
  });
}

/**
 * Save some settings. A value of null (or '') removes the saved one, so the environment variable is used again.
 * Returns the names that changed.
 */
export async function saveSettings(values, by) {
  const changed = [];
  const problems = [];
  for (const [name, raw] of Object.entries(values || {})) {
    const f = FIELDS[name];
    if (!f) { problems.push(`${name} is not a setting`); continue; }
    if (raw === null || raw === '') continue;
    const v = String(raw).trim();
    const why = f.check?.(v);
    if (why) problems.push(`${name} ${why}`);
  }
  if (problems.length) throw new HttpError(400, problems.join('; '));
  for (const [name, raw] of Object.entries(values)) {
    const f = FIELDS[name];
    if (raw === null || String(raw).trim() === '') {
      const { rowCount } = await query('DELETE FROM site_settings WHERE key=$1', [name]);
      if (rowCount) changed.push(name);
      continue;
    }
    const v = String(raw).trim().slice(0, 2000);
    if (!f.secret && saved.get(name) === v) continue;
    await query(
      `INSERT INTO site_settings (key, value, secret, updated_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, secret=EXCLUDED.secret, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [name, f.secret ? encrypt(v) : v, !!f.secret, by]);
    changed.push(name);
  }
  if (changed.length) await loadSettings();
  return changed;
}

// ── Maintenance mode ──
export const maintenanceOn = () => setting('MAINTENANCE_MODE') === 'true';
export const maintenanceMessage = () => (setting('MAINTENANCE_MESSAGE') || '').trim()
  || 'Mileage Tracker is down for maintenance. Anything you log on this device is kept and syncs when it is back.';
