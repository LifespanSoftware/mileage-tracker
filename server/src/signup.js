// Public sign-up (ADMIN_STANDARD.md, Public sign-up and the public site): the sign-up modes, the sign-up page, email
// confirmation, the welcome email, email preferences with one-click unsubscribe, and the landing page.
import crypto from 'node:crypto';
import { query, withTx } from './db.js';
import { HttpError, readRaw, sendHtml } from './http.js';
import { api } from './api.js';
import { authenticateAdmin, authenticate, hashPassword } from './auth.js';
import { audit } from './audit.js';
import { signupMode, selfSignupOpen } from './settings.js';
import { mailConfigured, appUrl, sendBranded } from './mail.js';
import { queueEvent } from './outbox.js';
import { checkForm, noteRefusal } from './botcheck.js';
import { notifyAdmin } from './support.js';
import { checkUnsubscribe, unsubscribeLink, unsubscribeHeaders, EMAIL_KINDS, prefOn } from './emails.js';
import { logError } from './errors.js';
import { pictureUrls } from './pictures.js';
import * as pages from './pages.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const CONFIRM_HOURS = 24;
const clip = (v, n) => String(v ?? '').slice(0, n);

/** The welcome email: once per person, with how to start. */
export async function sendWelcome(user) {
  if (user.welcomed_at || !mailConfigured()) return false;
  const to = user.username.includes('@') ? user.username : user.email;
  if (!to) return false;
  const { rowCount } = await query('UPDATE users SET welcomed_at=now() WHERE id=$1 AND welcomed_at IS NULL', [user.id]);
  if (!rowCount) return false;
  await sendBranded({
    to, subject: 'Welcome to Mileage Tracker', heading: `Welcome${user.display_name ? `, ${user.display_name}` : ''}`,
    paragraphs: [
      'Three things to do first:',
      '1. Open Rates and add your rate per mile (the HMRC rate is 45p for the first 10,000 business miles).',
      '2. On Log, enter your first journey: the miles, or the odometer at the start and end.',
      '3. At the end of the month, open Report and make your claim as a PDF or CSV.',
      'On a phone, use Add to Home Screen to install it; it works without a signal.',
    ],
    button: { label: 'Open Mileage Tracker', url: `${appUrl()}/` },
    reason: 'You get this one email because you created an account (or were invited) on Mileage Tracker. We will not send it again.',
  }).catch((e) => logError('job', e, { job: 'welcome email' }));
  return true;
}

async function sendConfirmation(user, to) {
  const token = crypto.randomBytes(32).toString('base64url');
  await query("DELETE FROM password_resets WHERE user_id=$1 AND purpose='confirm'", [user.id]);
  await query(`INSERT INTO password_resets (token_hash, user_id, expires_at, purpose) VALUES ($1,$2, now() + make_interval(hours => $3), 'confirm')`,
    [sha256(token), user.id, CONFIRM_HOURS]);
  await sendBranded({
    to, subject: 'Confirm your email address for Mileage Tracker', heading: 'Confirm your email address',
    paragraphs: ['Use the button to confirm that this address is yours and finish creating your account.', `The link works for ${CONFIRM_HOURS} hours.`, "If you didn't ask for this, ignore this email: nothing is created until you confirm."],
    button: { label: 'Confirm my email address', url: `${appUrl()}/confirm?token=${token}` },
    reason: 'You get it because this address was used to create an account.',
  });
}

const form = async (req) => new URLSearchParams((await readRaw(req, 20 * 1024)).toString('utf8'));
const fieldsOf = (f) => Object.fromEntries(f.entries());

/** POST /signup. Always answers the same page whatever happened to the account, so nobody can find out who has one. */
async function signup(req, res, ip) {
  const f = fieldsOf(await form(req));
  const mode = signupMode();
  if (!selfSignupOpen()) return sendHtml(res, 403, pages.signupPage({ mode }));
  if (!mailConfigured()) return sendHtml(res, 503, pages.signupPage({ mode, notice: 'Sign-up is not available yet: email is not set up on this server.' }));
  let check;
  try { check = await checkForm({ fields: f, ip, form: 'signup', perHour: 5 }); } catch (e) {
    if (e instanceof HttpError) return sendHtml(res, e.status, pages.signupPage({ mode, notice: pages.esc(e.message), values: f }));
    throw e;
  }
  const email = clip(f.email, 200).trim().toLowerCase();
  const password = String(f.password || '');
  if (check.ok) {
    if (!EMAIL_RE.test(email)) return sendHtml(res, 400, pages.signupPage({ mode, notice: "That doesn't look like an email address.", values: f }));
    if (password.length < 8) return sendHtml(res, 400, pages.signupPage({ mode, notice: 'Choose a password of at least 8 characters.', values: { ...f, password: '' } }));
    const { rows } = await query('SELECT id FROM users WHERE username=$1', [email]);
    if (!rows[0]) {
      const created = await query(
        `INSERT INTO users (username, display_name, password_hash, email, email_confirmed, pending_approval, self_signup, email_prefs)
         VALUES ($1,$2,$3,$1,false,$4,true,$5) RETURNING *`,
        [email, clip(f.name, 100).trim(), await hashPassword(password), mode === 'approval', JSON.stringify({ reminder: f.reminder === '1' })]);
      await audit(null, 'auth.signup', { target: email, detail: { mode }, ip });
      await sendConfirmation(created.rows[0], email).catch((e) => logError('job', e, { job: 'sign-up confirmation email' }));
    }
  } else {
    noteRefusal('signup', check.reason, ip);
  }
  return sendHtml(res, 200, pages.signupDonePage());
}

/** The link in the sign-up email: GET shows a button, POST uses the token. */
async function confirm(req, res, url) {
  let token;
  if (req.method === 'POST') token = (await form(req)).get('token');
  else token = url.searchParams.get('token');
  token = String(token || '');
  if (req.method !== 'POST') return sendHtml(res, 200, pages.confirmPage({ token, state: 'form' }));
  const user = await withTx(async (c) => {
    const { rows } = await c.query(
      `DELETE FROM password_resets r USING users u WHERE r.token_hash=$1 AND r.purpose='confirm' AND r.expires_at > now() AND u.id=r.user_id
       RETURNING u.id`, [sha256(token)]);
    if (!rows[0]) return null;
    const up = await c.query('UPDATE users SET email_confirmed=true, updated_at=now() WHERE id=$1 RETURNING *', [rows[0].id]);
    return up.rows[0];
  });
  if (!user) return sendHtml(res, 400, pages.confirmPage({ token, state: 'bad', message: 'That link has expired or was already used. Create your account again to get a new one.' }));
  await audit(user, 'auth.email_confirmed', { target: user.username });
  if (user.pending_approval) {
    await askForApproval(user);
    return sendHtml(res, 200, pages.confirmPage({ state: 'done', message: 'Your email address is confirmed. An administrator will approve your account, and you will get an email when you can sign in.' }));
  }
  await sendWelcome(user);
  return sendHtml(res, 200, pages.confirmPage({ state: 'done', message: 'Your email address is confirmed. You can sign in now.' }));
}

/** /unsubscribe?u=&k=&s=: GET asks, POST (a button, or a mail program's one click) does it. */
async function unsubscribe(req, res, url) {
  const u = url.searchParams.get('u') || '';
  const k = url.searchParams.get('k') || '';
  const valid = /^[0-9a-f-]{36}$/i.test(u) && !!EMAIL_KINDS[k] && checkUnsubscribe(u, k, url.searchParams.get('s'));
  const label = valid ? EMAIL_KINDS[k].label : '';
  if (req.method === 'POST' && valid) {
    await readRaw(req, 4096).catch(() => {});
    await query(`UPDATE users SET email_prefs = email_prefs || jsonb_build_object($2::text, false) WHERE id=$1`, [u, k]);
    return sendHtml(res, 200, pages.unsubscribePage({ valid, done: true, label }));
  }
  return sendHtml(res, valid ? 200 : 400, pages.unsubscribePage({ valid, done: false, label, query: url.searchParams.toString() }));
}

export async function handleSignup(req, res, url, ip) {
  const p = url.pathname;
  const get = req.method === 'GET' || req.method === 'HEAD';
  if (p === '/welcome' && get) {
    sendHtml(res, 200, req.method === 'HEAD' ? '' : pages.landingPage({ signup: selfSignupOpen(), pictures: await pictureUrls(), base: appUrl() }), { index: true });
    return true;
  }
  if (p === '/signup' && get) { sendHtml(res, 200, pages.signupPage({ mode: signupMode() })); return true; }
  if (p === '/signup' && req.method === 'POST') { await signup(req, res, ip); return true; }
  if (p === '/confirm' && (get || req.method === 'POST')) { await confirm(req, res, url); return true; }
  if (p === '/unsubscribe' && (get || req.method === 'POST')) { await unsubscribe(req, res, url); return true; }
  return false;
}

// ───────────────────────── Admin: approve people ─────────────────────────

export const waitingUser = (u) => ({
  id: `user-${u.id}`, kind: 'new_user', summary: `${u.display_name || u.username} (${u.username}) asked for an account`, reason: '',
  status: 'pending', requested_by: u.username, requested_at: u.created_at,
});

api.post('/api/users/:id/approve', async (req) => {
  await approveUser(req.params.id, await authenticateAdmin(req), req.ip);
  return { ok: true };
});

export async function approveUser(id, admin, ip) {
  const { rows } = await query('UPDATE users SET pending_approval=false, updated_at=now() WHERE id::text=$1 AND pending_approval RETURNING *', [id]);
  if (!rows[0]) throw new HttpError(404, 'Nobody is waiting for approval with that id');
  await audit(admin, 'auth.signup_approved', { target: rows[0].username, ip });
  await queueEvent('approval.decided', { ...waitingUser(rows[0]), status: 'applied', by: admin.username });
  if (rows[0].email_confirmed) {
    sendBranded({ to: rows[0].email || rows[0].username, subject: 'Your Mileage Tracker account is approved', heading: 'You are approved',
      paragraphs: ['An administrator approved your account. You can sign in now.'], button: { label: 'Sign in', url: `${appUrl()}/` },
      reason: 'You get it because you asked for an account on Mileage Tracker.' }).catch((e) => logError('job', e, { job: 'approval email' }));
    await sendWelcome(rows[0]);
  }
}

api.post('/api/users/:id/reject', async (req) => {
  await rejectUser(req.params.id, await authenticateAdmin(req), req.ip);
  return { ok: true };
});

export async function rejectUser(id, admin, ip) {
  const { rows } = await query('DELETE FROM users WHERE id::text=$1 AND pending_approval AND self_signup RETURNING *', [id]);
  if (!rows[0]) throw new HttpError(404, 'Nobody is waiting for approval with that id');
  await audit(admin, 'auth.signup_rejected', { target: rows[0].username, ip });
  await queueEvent('approval.decided', { ...waitingUser(rows[0]), status: 'rejected', by: admin.username });
}

/** Someone's account is ready but for an administrator's yes: tell the admins, here and in the Network Manager. */
export async function askForApproval(user) {
  await queueEvent('approval.waiting', waitingUser(user));
  notifyAdmin('New sign-up waiting for approval (Mileage Tracker)', `${user.display_name || user.username} (${user.username}) is waiting for approval.\n\nApprove or reject them under Settings → Users.`);
}

// ───────────────────────── Email preferences ─────────────────────────

const prefsOut = (u) => ({ kinds: Object.entries(EMAIL_KINDS).map(([kind, k]) => ({ kind, label: k.label, on: prefOn(u.email_prefs, kind) })) });
api.get('/api/me/email-prefs', async (req) => prefsOut(await authenticate(req)));
api.put('/api/me/email-prefs', async (req) => {
  const me = await authenticate(req);
  const next = { ...(me.email_prefs || {}) };
  for (const kind of Object.keys(EMAIL_KINDS)) if (typeof req.body[kind] === 'boolean') next[kind] = req.body[kind];
  await query('UPDATE users SET email_prefs=$2 WHERE id=$1', [me.id, JSON.stringify(next)]);
  return prefsOut({ ...me, email_prefs: next });
});

/** The monthly claim reminder: on the first days of a month, to people who switched it on and logged journeys last month. */
export async function sendReminders(now = new Date()) {
  if (!mailConfigured()) return 'Email is not set up';
  const month = now.toISOString().slice(0, 7);
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const { rows } = await query(
    `SELECT u.* FROM users u WHERE u.is_active AND u.email_confirmed AND NOT u.pending_approval
       AND (u.email_prefs->>'reminder')::boolean IS TRUE AND u.reminded_month IS DISTINCT FROM $1
       AND EXISTS (SELECT 1 FROM trips t WHERE t.user_id=u.id AND NOT t.deleted AND t.trip_date >= $2 AND t.trip_date < $3)`,
    [month, prev.toISOString().slice(0, 10), new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10)]);
  let sent = 0;
  for (const u of rows) {
    const to = u.email || (u.username.includes('@') ? u.username : '');
    if (!to) continue;
    const link = unsubscribeLink(appUrl(), u.id, 'reminder');
    try {
      await sendBranded({
        to, subject: 'Time to make your mileage claim', heading: 'Your claim for last month',
        paragraphs: [`You logged journeys in ${prev.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}. Open Report to make the claim.`],
        button: { label: 'Open Report', url: `${appUrl()}/#report` },
        reason: 'You get it because you asked for a reminder at the start of each month.', unsubscribeUrl: link, headers: unsubscribeHeaders(link),
      });
      await query('UPDATE users SET reminded_month=$2 WHERE id=$1', [u.id, month]);
      sent++;
    } catch (e) { logError('job', e, { job: 'claim reminder' }); }
  }
  return sent ? `${sent} reminder${sent === 1 ? '' : 's'} sent` : 'Nothing to send';
}

/** Self-sign-ups that never confirmed their address are deleted after a week. */
export async function tidyUnconfirmed() {
  const { rowCount } = await query(`DELETE FROM users WHERE self_signup AND NOT email_confirmed AND created_at < now() - interval '7 days'`);
  return rowCount;
}
