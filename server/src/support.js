// Help, support and legal for users (ADMIN_STANDARD.md, "Help, support and legal for users"): the public pages, the
// contact form, "Report a problem" and "Suggest an idea", download and delete my own data, announcements, the status
// page and the legal copy published in the Network Manager.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query, withTx } from './db.js';
import { HttpError, readRaw, sendBytes, sendHtml, sendJson } from './http.js';
import { api } from './api.js';
import { authenticate, authenticateAdmin, hasPassword, hubPerson, verifyPassword } from './auth.js';
import { limitAttempts } from './ratelimit.js';
import { audit } from './audit.js';
import { maintenanceOn, maintenanceMessage, setting } from './settings.js';
import { mailWorking, sendBranded, smtpConfigured } from './mail.js';
import { logError } from './errors.js';
import { deleteReportObject } from './backup.js';
import * as pages from './pages.js';
import { queueEvent } from './outbox.js';
import { ideaTodo } from './ideas.js';
import { checkForm, noteRefusal } from './botcheck.js';

const VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clip = (v, n) => String(v ?? '').slice(0, n);
const MESSAGE_LIMIT = { windowMs: 60 * 60 * 1000, limit: 5 };     // contact messages per address per hour
const FEEDBACK_LIMIT = { windowMs: 60 * 60 * 1000, limit: 10 };   // reports and ideas per person per hour
export const STATUSES = ['new', 'waiting', 'answered', 'closed'];

/** Who is signed in, or null: for the places that work with or without an account. */
const optionalUser = (req) => authenticate(req).catch(() => null);

/** Tell the admin a message arrived, by email if email is set up. Never throws. */
export function notifyAdmin(subject, text) {
  const to = (setting('ALERT_EMAIL') || '').trim();
  if (!to || !smtpConfigured()) return;
  sendBranded({ to, subject, heading: subject, paragraphs: text.split('\n\n'), reason: 'You get it because your address is under "Send alerts to" on Site settings.' }).catch((e) => logError('job', e, { job: 'support message email' }));
}

/** A message as the Network Manager sees it (HUB_INTEGRATION.md section 2). */
export const hubMessage = (m) => ({
  id: m.id, kind: m.kind === 'problem' ? 'problem' : 'contact', name: m.name, email: m.email, subject: m.text.split('\n')[0].slice(0, 80),
  status: m.status, page: m.page || null, version: m.version || null, error_id: m.error_id ? String(m.error_id) : null, created_at: m.created_at,
});

async function saveMessage({ kind, user, name, email, text, page = '', version = '', errorId = null, screenshot = null }) {
  const { rows } = await query(
    `INSERT INTO support_messages (kind, user_id, name, email, text, page, version, error_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [kind, user?.id || null, name, email, text, page, version, errorId]);
  if (screenshot) await query('INSERT INTO support_screenshots (message_id, mime, data) VALUES ($1,$2,$3)', [rows[0].id, screenshot.mime, screenshot.data]);
  if (kind === 'idea') await queueEvent('idea.suggested', { ...ideaTodo(rows[0]), ...hubPerson(user) });
  else await queueEvent(kind === 'problem' ? 'problem.reported' : 'message.new', { ...hubMessage(rows[0]), text, ...hubPerson(user) });
  const label = { contact: 'Message', problem: 'Problem report', idea: 'Idea' }[kind];
  notifyAdmin(`${label} from ${name || email || 'a user'} (Mileage Tracker)`, `${text}\n\n${[name, email, page && `page ${page}`, version && `version ${version}`, screenshot && 'with a screenshot (Settings, Help and your data, Messages from people)'].filter(Boolean).join(' · ')}`);
  return rows[0].id;
}

// ───────────────────────── Contact form ─────────────────────────

/** Used by the form on /help and by the app. Signed in, the name and email come from the account. */
export async function sendContact({ user, name, email, message, ip }) {
  await limitAttempts(`contact:${user?.id || ip}`, MESSAGE_LIMIT);
  const text = clip(message, 4000).trim();
  if (!text) throw new HttpError(400, 'Write a message first');
  const from = clip(email || user?.email || (EMAIL_RE.test(user?.username || '') ? user.username : ''), 200).trim().toLowerCase();
  if (from && !EMAIL_RE.test(from)) throw new HttpError(400, "That doesn't look like an email address");
  if (!from) throw new HttpError(400, 'Add an email address so we can reply');
  return saveMessage({ kind: 'contact', user, name: clip(name || user?.display_name, 100).trim(), email: from, text });
}
api.post('/api/contact', async (req) => {
  const user = await optionalUser(req);
  await sendContact({ user, name: req.body.name, email: req.body.email, message: req.body.message, ip: req.ip });
  return { ok: true };
});

// ───────────────────────── Report a problem, Suggest an idea ─────────────────────────

/** The optional screenshot on a problem report: base64 of a JPEG, PNG or WebP, checked by its first bytes. */
function readScreenshot(value) {
  if (!value) return null;
  if (typeof value !== 'string' || value.length > 4 * 1024 * 1024) throw new HttpError(413, 'That screenshot is too large. Try a smaller one.');
  const data = Buffer.from(value, 'base64');
  const mime = data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg'
    : data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png'
      : data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;
  if (!mime) throw new HttpError(400, 'The screenshot has to be a JPEG, PNG or WebP picture');
  return { mime, data };
}

api.post('/api/feedback', async (req) => {
  const me = await authenticate(req);
  const kind = req.body.kind === 'idea' ? 'idea' : 'problem';
  await limitAttempts(`feedback:${me.id}`, FEEDBACK_LIMIT);
  const text = clip(req.body.text, 4000).trim();
  if (!text) throw new HttpError(400, kind === 'idea' ? 'Describe your idea first' : 'Say what went wrong first');
  const screenshot = kind === 'problem' ? readScreenshot(req.body.screenshot) : null;
  // The error this person had in the last 10 minutes, if any, so the report can be matched to it.
  let errorId = null;
  if (kind === 'problem') {
    const { rows } = await query(
      `SELECT id FROM error_log WHERE context->>'user' = $1 AND last_at > now() - interval '10 minutes' ORDER BY last_at DESC LIMIT 1`, [me.username]);
    errorId = rows[0]?.id ?? null;
  }
  const id = await saveMessage({
    kind, user: me, name: me.display_name, email: me.email || (EMAIL_RE.test(me.username) ? me.username : ''), text,
    page: clip(req.body.page, 100), version: clip(req.body.version || VERSION, 20), errorId, screenshot,
  });
  return { ok: true, id, errorId };
});

/** Ideas already sent, newest first, so a person can say "me too" instead of sending another. */
api.get('/api/feedback/ideas', async (req) => {
  const me = await authenticate(req);
  const { rows } = await query(
    `SELECT m.id, m.text, m.me_too, (m.user_id = $1) AS mine, EXISTS (SELECT 1 FROM support_me_too t WHERE t.message_id = m.id AND t.user_id = $1) AS agreed
     FROM support_messages m WHERE m.kind = 'idea' AND m.status <> 'closed' ORDER BY m.me_too DESC, m.created_at DESC LIMIT 50`, [me.id]);
  return { ideas: rows.map((r) => ({ id: r.id, text: r.text, meToo: r.me_too, mine: r.mine, agreed: r.agreed || r.mine })) };
});

api.post('/api/feedback/:id/me-too', async (req) => {
  const me = await authenticate(req);
  if (!UUID_RE.test(req.params.id)) throw new HttpError(404, 'Not found');
  const out = await withTx(async (c) => {
    const { rows } = await c.query(`SELECT user_id FROM support_messages WHERE id=$1 AND kind='idea'`, [req.params.id]);
    if (!rows[0]) throw new HttpError(404, 'Not found');
    if (rows[0].user_id === me.id) return null;
    const ins = await c.query('INSERT INTO support_me_too (message_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1', [req.params.id, me.id]);
    if (ins.rowCount) await c.query('UPDATE support_messages SET me_too = me_too + 1 WHERE id=$1', [req.params.id]);
    return true;
  });
  const { rows } = await query('SELECT * FROM support_messages WHERE id=$1', [req.params.id]);
  if (out) await queueEvent('todo.changed', { ...ideaTodo(rows[0]), change: 'me_too' });
  return { ok: true, meToo: rows[0].me_too, added: !!out };
});

// ───────────────────────── Admin: the messages ─────────────────────────

const messageOut = (r) => ({
  id: r.id, kind: r.kind, name: r.name, email: r.email, text: r.text, page: r.page, version: r.version, errorId: r.error_id,
  status: r.status, meToo: r.me_too, reply: r.reply, createdAt: r.created_at, user: r.username || null, hasScreenshot: !!r.has_screenshot,
});

api.get('/api/admin/messages', async (req) => {
  await authenticateAdmin(req);
  const status = req.url.searchParams.get('status');
  const { rows } = await query(
    `SELECT m.*, u.username, EXISTS (SELECT 1 FROM support_screenshots s WHERE s.message_id = m.id) AS has_screenshot FROM support_messages m LEFT JOIN users u ON u.id = m.user_id
     WHERE ($1::text IS NULL OR m.status = $1) ORDER BY m.created_at DESC LIMIT 200`, [STATUSES.includes(status) ? status : null]);
  return { messages: rows.map(messageOut) };
});

api.get('/api/admin/messages/:id/screenshot', async (req, res) => {
  await authenticateAdmin(req);
  const { rows } = UUID_RE.test(req.params.id) ? await query('SELECT mime, data FROM support_screenshots WHERE message_id=$1', [req.params.id]) : { rows: [] };
  if (!rows[0]) throw new HttpError(404, 'That report has no screenshot');
  sendBytes(res, rows[0].mime, rows[0].data);
});

api.post('/api/admin/messages/:id/status', async (req) => {
  const admin = await authenticateAdmin(req);
  if (!UUID_RE.test(req.params.id) || !STATUSES.includes(req.body.status)) throw new HttpError(400, 'Choose a status');
  await setMessageStatus(req.params.id, req.body.status, admin, req.ip);
  return { ok: true };
});

export async function setMessageStatus(id, status, admin, ip) {
  const { rows } = await query('UPDATE support_messages SET status=$2 WHERE id=$1 RETURNING *', [id, status]);
  if (!rows[0]) throw new HttpError(404, 'There is no message with that id');
  await queueEvent(rows[0].kind === 'idea' ? 'todo.changed' : 'message.updated', { ...(rows[0].kind === 'idea' ? ideaTodo(rows[0]) : hubMessage(rows[0])), change: 'status' });
  await audit(admin, 'support.status', { target: id, detail: { status }, ip });
  return rows[0];
}

/** The reply goes by email in the app's name, and is kept with the message. */
api.post('/api/admin/messages/:id/reply', async (req) => {
  const admin = await authenticateAdmin(req);
  const text = clip(req.body.text, 4000).trim();
  if (!UUID_RE.test(req.params.id) || !text) throw new HttpError(400, 'Write a reply first');
  await replyToMessage(req.params.id, text, admin, req.ip);
  return { ok: true };
});

/** Email a reply in the app's name and keep it with the message. Used here and by the Network Manager (hub.js). */
export async function replyToMessage(id, text, admin, ip) {
  const { rows } = await query('SELECT * FROM support_messages WHERE id=$1', [id]);
  const m = rows[0];
  if (!m) throw new HttpError(404, 'There is no message with that id');
  if (!m.email) throw new HttpError(409, 'This message has no email address to reply to');
  if (!smtpConfigured()) throw new HttpError(409, 'Email is not set up on this server (Settings, Site settings)');
  await sendBranded({
    to: m.email, subject: 'Re: your message to Mileage Tracker', heading: 'A reply to your message',
    paragraphs: [text, `Your message: ${m.text}`], reason: 'You get it because you wrote to us through Mileage Tracker.',
  });
  const { rows: [saved] } = await query(`UPDATE support_messages SET reply=$2, status='answered', thread = thread || $3::jsonb WHERE id=$1 RETURNING *`,
    [m.id, text, JSON.stringify([{ from: 'team', text, at: new Date().toISOString(), by: admin.username }])]);
  await queueEvent(m.kind === 'idea' ? 'todo.changed' : 'message.updated', { ...(m.kind === 'idea' ? ideaTodo(saved) : hubMessage(saved)), change: 'reply' });
  await audit(admin, 'support.reply', { target: m.id, ip });
  return saved;
}

// ───────────────────────── Announcements ─────────────────────────

export const activeAnnouncements = async () => (await query(
  `SELECT id, text, level FROM announcements WHERE (starts_at IS NULL OR starts_at <= now()) AND (until_at IS NULL OR until_at > now())
   ORDER BY coalesce(starts_at, created_at) DESC LIMIT 5`)).rows;

/** The banner, and a notice when the legal copy changed in an important way (people see it once per version). */
api.get('/api/announcements', async () => ({ announcements: await activeAnnouncements(), legalNotice: await legalNotice() }));

api.get('/api/admin/announcements', async (req) => {
  await authenticateAdmin(req);
  const { rows } = await query('SELECT id, text, level, until_at, created_by, created_at FROM announcements ORDER BY created_at DESC LIMIT 50');
  return { announcements: rows };
});
api.post('/api/admin/announcements', async (req) => {
  const admin = await authenticateAdmin(req);
  return { ok: true, id: await addAnnouncement(req.body, admin, req.ip) };
});

/** Adds one, or changes it when it has an id that is already here: the Network Manager gives each of its own an id. */
export async function addAnnouncement(body, admin, ip) {
  const text = clip(body.text, 500).trim();
  if (!text) throw new HttpError(400, 'Write the announcement first');
  if (body.id !== undefined && !UUID_RE.test(String(body.id))) throw new HttpError(400, 'The id must be a UUID');
  const date = (v, name) => {
    const d = v ? new Date(v) : null;
    if (d && Number.isNaN(d.getTime())) throw new HttpError(400, `That ${name} date is not a date`);
    return d;
  };
  const from = date(body.from, 'start');
  const until = date(body.until, 'end');
  if (from && until && until <= from) throw new HttpError(400, 'It must end after it starts');
  const level = body.level === 'important' ? 'important' : ['warn', 'warning'].includes(body.level) ? 'warn' : 'info';
  const { rows } = await query(
    `INSERT INTO announcements (id, text, level, starts_at, until_at, created_by) VALUES (coalesce($1::uuid, gen_random_uuid()),$2,$3,$4,$5,$6)
     ON CONFLICT (id) DO UPDATE SET text=excluded.text, level=excluded.level, starts_at=excluded.starts_at, until_at=excluded.until_at
     RETURNING id, (xmax = 0) AS added`, [body.id ?? null, text, level, from, until, admin.username]);
  await audit(admin, rows[0].added ? 'announcement.create' : 'announcement.update', { target: rows[0].id, ip });
  return rows[0].id;
}
/** Takes one off, or 404 when it isn't there. */
export async function removeAnnouncement(id, admin, ip) {
  if (!UUID_RE.test(id)) throw new HttpError(404, 'Not found');
  const { rowCount } = await query('DELETE FROM announcements WHERE id=$1', [id]);
  if (!rowCount) throw new HttpError(404, 'Not found');
  await audit(admin, 'announcement.delete', { target: id, ip });
  return { ok: true };
}
api.delete('/api/admin/announcements/:id', async (req) => removeAnnouncement(req.params.id, await authenticateAdmin(req), req.ip));

// ───────────────────────── Legal copy from the Network Manager ─────────────────────────
// The bank pushes the copy with PUT /api/hub/legal and its hub key (HUB_API_KEY). The app keeps its own copy, so the
// pages still show when the bank is down, and shows the newest one whose date has come.

const sameKey = (given, wanted) => {
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(wanted)).digest();
  return crypto.timingSafeEqual(a, b);
};

/** The older way in, for the legal copy only: the bearer key HUB_API_KEY, for a server without the app key. */
export function oldHubKeyOk(headers) {
  const wanted = (setting('HUB_API_KEY') || '').trim();
  const header = String(headers.authorization || '');
  return !!wanted && header.startsWith('Bearer ') && sameKey(header.slice(7), wanted);
}

/** Save the documents the Network Manager published. Returns how many. */
export async function saveLegal(documents) {
  const docs = Array.isArray(documents) ? documents : [];
  if (!docs.length || docs.length > 20) throw new HttpError(400, 'Send between 1 and 20 documents');
  for (const d of docs) {
    if (!['privacy', 'terms', 'cookies'].includes(d?.kind) || !clip(d.version, 40).trim() || !/^\d{4}-\d{2}-\d{2}/.test(String(d.effective)) || !String(d.html || '').trim()) {
      throw new HttpError(400, 'Each document needs kind (privacy, terms or cookies), version, effective (YYYY-MM-DD) and html');
    }
  }
  await withTx(async (c) => {
    for (const d of docs) {
      await c.query(
        `INSERT INTO legal_documents (kind, version, effective, important, html) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (kind, version) DO UPDATE SET effective=EXCLUDED.effective, important=EXCLUDED.important, html=EXCLUDED.html, received_at=now()`,
        [d.kind, clip(d.version, 40).trim(), String(d.effective).slice(0, 10), d.important === true, String(d.html).slice(0, 200000)]);
    }
  });
  return docs.length;
}

/** The copy in force today for a page, or null to use the built-in text. */
export async function currentLegal(kind) {
  const { rows } = await query(
    `SELECT version, effective, html FROM legal_documents WHERE kind=$1 AND effective <= CURRENT_DATE ORDER BY effective DESC, received_at DESC LIMIT 1`, [kind]);
  return rows[0] || null;
}

/** The newest important change in force within the last 60 days, for the notice. */
async function legalNotice() {
  const { rows } = await query(
    `SELECT kind, version, effective FROM legal_documents WHERE important AND effective <= CURRENT_DATE AND effective > CURRENT_DATE - 60
     ORDER BY effective DESC LIMIT 1`);
  return rows[0] ? { kind: rows[0].kind, version: rows[0].version, effective: rows[0].effective, url: `/${rows[0].kind}` } : null;
}

// ───────────────────────── Status ─────────────────────────

/** Whether the app works right now, for /status and /api/public/status. Never has personal details or error text. */
export async function currentStatus() {
  let dbOk = true;
  try { await query('SELECT 1'); } catch { dbOk = false; }
  const maintenance = maintenanceOn();
  let announcements = [];
  if (dbOk) announcements = await activeAnnouncements().catch(() => []);
  const checks = [
    { name: 'Signing in', ok: dbOk && !maintenance },
    { name: 'Saving and syncing your journeys', ok: dbOk && !maintenance },
  ];
  if (smtpConfigured()) checks.push({ name: 'Sending email', ok: mailWorking() });
  const state = maintenance ? 'maintenance' : checks.every((c) => c.ok) ? 'ok' : 'problem';
  return { state, checkedAt: new Date().toISOString(), checks, announcements: announcements.map((a) => ({ text: a.text, level: a.level })), maintenance: maintenance ? maintenanceMessage() : null };
}
api.get('/api/public/status', async () => currentStatus());

// ───────────────────────── Download my data, delete my account ─────────────────────────

const rowsOf = async (sql, id) => (await query(sql, [id])).rows;

export async function exportFor(me) {
  const [rates, trips, fuel, vehicles, reportSettings, archives, receipts, sessions, messages] = await Promise.all([
    rowsOf('SELECT id, label, pence_per_mile, start_date, end_date, deleted FROM rate_periods WHERE user_id=$1 ORDER BY start_date', me.id),
    rowsOf('SELECT id, trip_date, description, start_odometer, end_odometer, miles, rate_override_pence, vehicle_id, deleted FROM trips WHERE user_id=$1 ORDER BY trip_date', me.id),
    rowsOf('SELECT id, purchase_date, amount_pence, litres, odometer, description, receipt_ids, vehicle_id, deleted FROM fuel_purchases WHERE user_id=$1 ORDER BY purchase_date', me.id),
    rowsOf('SELECT id, name, deleted FROM vehicles WHERE user_id=$1', me.id),
    rowsOf('SELECT days, updated_at FROM report_settings WHERE user_id=$1', me.id),
    rowsOf('SELECT report_month, filename, size_bytes, created_at FROM report_archives WHERE user_id=$1 ORDER BY report_month', me.id),
    rowsOf('SELECT id, mime, size_bytes, created_at FROM receipt_files WHERE user_id=$1', me.id),
    rowsOf('SELECT device, ip, created_at, last_seen_at FROM sessions WHERE user_id=$1 AND revoked_at IS NULL ORDER BY created_at', me.id),
    rowsOf('SELECT kind, text, status, reply, created_at FROM support_messages WHERE user_id=$1 ORDER BY created_at', me.id),
  ]);
  return {
    exportedAt: new Date().toISOString(), app: 'Mileage Tracker', version: VERSION,
    account: { username: me.username, displayName: me.display_name, email: me.email || '', isAdmin: me.is_admin, vehicle: me.vehicle, twoStepOn: !!me.totp_enabled, createdAt: me.created_at },
    ratePeriods: rates, journeys: trips, fuelPurchases: fuel, vehicles, reportSettings, savedReports: archives,
    receiptFiles: receipts.map((r) => ({ ...r, download: `/api/files/${r.id}` })), signedInDevices: sessions, messagesYouSent: messages,
    note: 'Receipt photos are not inside this file: each one can be downloaded from the address beside it while you are signed in.',
  };
}

api.get('/api/me/export', async (req) => {
  const me = await authenticate(req);
  await audit(me, 'account.export', { target: me.username, ip: req.ip });
  return exportFor(me);
});

api.post('/api/me/delete', async (req) => {
  const me = await authenticate(req);
  if (hasPassword(me)) {
    if (!(await verifyPassword(String(req.body.password || ''), me.password_hash))) throw new HttpError(400, 'That password is not right');
  } else {
    // No password here (they joined with Tavvi.app): a fresh sign-in shows it's them.
    const { rows } = await query("SELECT 1 FROM sessions WHERE id=$1 AND created_at > now() - interval '10 minutes'", [me.session_id]);
    if (!rows[0]) throw new HttpError(403, 'Sign out, sign in again with Tavvi.app, then delete your account within 10 minutes.');
  }
  if (req.body.confirm !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm');
  if (me.is_admin) {
    const { rows } = await query('SELECT count(*)::int AS n FROM users WHERE is_admin AND is_active AND id <> $1', [me.id]);
    if (!rows[0].n) throw new HttpError(409, 'You are the only administrator. Make someone else an administrator first.');
  }
  const archives = await rowsOf('SELECT object_key FROM report_archives WHERE user_id=$1', me.id);
  await query('DELETE FROM support_screenshots WHERE message_id IN (SELECT id FROM support_messages WHERE user_id=$1)', [me.id]);
  // Everything of theirs goes with the row (every table points at users with ON DELETE CASCADE); their messages stay, unlinked.
  await query('DELETE FROM sessions WHERE user_id=$1', [me.id]);
  await query('DELETE FROM users WHERE id=$1', [me.id]);
  for (const a of archives) await Promise.resolve(deleteReportObject(a.object_key)).catch(() => {});
  await audit(null, 'account.delete', { target: me.username, ip: req.ip });
  return { ok: true };
});

// ───────────────────────── The public pages ─────────────────────────

const PUBLIC_GET = new Set(['/help', '/privacy', '/terms', '/cookies', '/accessibility', '/status']);

/** Answers /help, /privacy, /terms, /cookies, /accessibility, /status and the contact form's POST. Returns false for anything else. */
export async function handlePublic(req, res, pathname, ip) {
  if (pathname === '/contact' && req.method === 'POST') {
    const raw = await readRaw(req, 20 * 1024);
    const form = new URLSearchParams(raw.toString('utf8'));
    try {
      const check = await checkForm({ fields: Object.fromEntries(form.entries()), ip, form: 'contact' });
      // A refused form (a bot, or too quick) gets the same thanks, and nothing is kept.
      if (!check.ok) noteRefusal('contact', check.reason, ip);
      else await sendContact({ user: null, name: form.get('name'), email: form.get('email'), message: form.get('message'), ip });
      sendHtml(res, 200, pages.thanksPage(true, 'Thank you. We have your message and will reply by email.'));
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      sendHtml(res, e.status, pages.thanksPage(false, e.message));
    }
    return true;
  }
  if (!PUBLIC_GET.has(pathname) || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  const name = pathname.slice(1);
  let html;
  if (name === 'help') html = pages.helpPage({ version: VERSION });
  else if (name === 'accessibility') html = pages.accessibilityPage();
  else if (name === 'status') html = pages.statusPage(await currentStatus());
  else html = pages.legalPage(name, await currentLegal(name).catch(() => null));
  sendHtml(res, 200, req.method === 'HEAD' ? '' : html);
  return true;
}
