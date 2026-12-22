import fsp from 'node:fs/promises';
import crypto, { randomUUID } from 'node:crypto';
import { validateReportUpload } from './report-upload.js';
import { putReportObject, getReportObject, deleteReportObject, reportObjectKey } from './backup.js';
import { query, withTx } from './db.js';
import { HttpError, createRouter, sendFile, sendBytes } from './http.js';
import { limitAttempts, refuseIfOver, hit, clearAttempts } from './ratelimit.js';
import { newSecret, verifyCode, otpauthUri } from './totp.js';
import { verifyRegistration, verifyAssertion, newChallenge, PasskeyError } from './webauthn.js';
import { mailConfigured, appUrl, sendBranded } from './mail.js';
import { maintenanceOn, maintenanceMessage, feature, features, currency, signupMode, selfSignupOpen, signInMode } from './settings.js';
import { audit } from './audit.js';
import { logError } from './errors.js';
import { count } from './usage.js';
import { readReceipt, receiptAiReady } from './ai.js';
import { altchaForApp, verifyAltcha, noteRefusal } from './botcheck.js';
import {
  authenticate, authenticateAdmin, hashPassword, verifyPassword, signToken, publicUser, hasPassword, DUMMY_HASH, startSession, SESSION_DAYS,
} from './auth.js';
import {
  runBackup, restoreBackup, fetchBackupFile, defaultTargets, s3Configured, BACKUP_DIR, backupSchedule,
  getKeep, setKeep, pruneBackups, MAX_KEEP, deleteBackupFile, exclusive, TARGETS, smbConfigured, NETWORK_RESTORE,
} from './backup.js';
import { netdb } from './networkdb.js';

export const api = createRouter();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// A plain username or an email address.
const USERNAME_RE = /^[a-z0-9._@+-]{3,100}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** An optional email address: '' for none. Throws if it's filled in but isn't one. */
function cleanEmail(v) {
  const email = str(v, 200).trim().toLowerCase();
  if (email && !EMAIL_RE.test(email)) throw new HttpError(400, "That doesn't look like an email address");
  return email;
}
/** Where a reset email for this account goes: the username if it's an address, else the saved email. */
const resetAddress = (u) => (u.username.includes('@') ? u.username : u.email || '');
const str = (v, max = 100) => String(v ?? '').slice(0, max);
const checkPassword = (p) => {
  if (!p || String(p).length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
};

// ───────────────────────── Auth & profile ─────────────────────────
// There is deliberately no sign-up endpoint. Accounts are created by an admin.

const MINUTES = 60 * 1000;
const LOGIN_LIMIT = { windowMs: 15 * MINUTES, limit: 20 };       // attempts per IP address
const CODE_LIMIT = { windowMs: 15 * MINUTES, limit: 10 };        // wrong two-step codes per account
const RESET_IP_LIMIT = { windowMs: 15 * MINUTES, limit: 10 };    // reset requests and attempts per IP address
const RESET_USER_LIMIT = { windowMs: 60 * MINUTES, limit: 3 };   // reset emails per account
const RESET_TTL_MINUTES = 60;
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

/** Check a two-step code: one from the authenticator app, or a one-off recovery code. */
async function checkSecondStep(user, code) {
  const key = `2fa:${user.id}`;
  await refuseIfOver(key, CODE_LIMIT);
  const step = verifyCode(user.totp_secret, code, Number(user.totp_last_step));
  if (step !== null) {
    await query('UPDATE users SET totp_last_step=$1 WHERE id=$2', [step, user.id]);
    return 'app';
  }
  const typed = sha256(String(code ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''));
  const { rows } = await query(
    `UPDATE users SET recovery_codes = recovery_codes - $1::text WHERE id=$2 AND recovery_codes ? $1::text RETURNING id`, [typed, user.id]);
  if (rows.length) return 'recovery';
  await hit(key, CODE_LIMIT.windowMs);
  return null;
}

// ───────────────────────── Passkeys ─────────────────────────
const CHALLENGE_MINUTES = 5;

/** The site's domain as the browser sees it: from the site address if set, else the Host header. */
function rpIdFor(host) {
  try { if (appUrl()) return new URL(appUrl()).hostname; } catch { /* fall through */ }
  return String(host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
}

async function newPasskeyChallenge(userId, purpose) {
  const challenge = newChallenge();
  await query('DELETE FROM passkey_challenges WHERE expires_at < now()');
  await query(`INSERT INTO passkey_challenges (challenge, user_id, purpose, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4))`,
    [challenge, userId, purpose, CHALLENGE_MINUTES]);
  return challenge;
}

/** The challenge a browser answers with, used once. */
async function takePasskeyChallenge(userId, purpose, answer) {
  const challenge = String(Buffer.from(String(answer?.clientDataJSON || ''), 'base64url').toString('utf8').match(/"challenge":"([\w-]+)"/)?.[1] || '');
  const { rows } = await query(
    'DELETE FROM passkey_challenges WHERE challenge=$1 AND user_id=$2 AND purpose=$3 AND expires_at > now() RETURNING challenge', [challenge, userId, purpose]);
  if (!rows[0]) throw new PasskeyError('That passkey request has expired. Try again.');
  return challenge;
}

async function passkeySignInOptions(user, host) {
  const { rows } = await query('SELECT credential_id FROM passkeys WHERE user_id=$1', [user.id]);
  if (!rows.length) return null;
  return {
    challenge: await newPasskeyChallenge(user.id, 'login'), rpId: rpIdFor(host), userVerification: 'required', timeout: 120000,
    allowCredentials: rows.map((r) => ({ type: 'public-key', id: r.credential_id })),
  };
}

/** Check a passkey answer for sign-in. Returns true, or false when it doesn't check out. */
async function checkPasskey(user, answer, host) {
  const key = `2fa:${user.id}`;
  await refuseIfOver(key, CODE_LIMIT);
  try {
    const { rows } = await query('SELECT * FROM passkeys WHERE user_id=$1 AND credential_id=$2', [user.id, String(answer?.id || '')]);
    if (!rows[0]) throw new PasskeyError("That passkey isn't on this account");
    const challenge = await takePasskeyChallenge(user.id, 'login', answer);
    const counter = verifyAssertion(answer, rows[0], { challenge, rpId: rpIdFor(host) });
    await query('UPDATE passkeys SET counter=$2, last_used_at=now() WHERE id=$1', [rows[0].id, counter]);
    return true;
  } catch (e) {
    if (!(e instanceof PasskeyError)) throw e;
    await hit(key, CODE_LIMIT.windowMs);
    return false;
  }
}

/**
 * Check a username, password and (if the account uses it) two-step code, with the usual attempt limits.
 * Returns { user }, or { error, twoFactorRequired } when it isn't enough to sign in. Used by the app's
 * sign-in and by the connector's sign-in page.
 */
export async function checkSignIn({ username: rawName, password: rawPassword, code, passkey, host, ip, recovery = false }) {
  await limitAttempts(`login:${ip}`, LOGIN_LIMIT);
  const username = str(rawName, 100).trim().toLowerCase();
  const password = String(rawPassword || '');
  if (!username || !password) throw new HttpError(400, 'Enter your username and password');
  const tavviOnly = signInMode() === 'tavvi';
  if (tavviOnly && !recovery) return { error: 'Sign in with your Tavvi.app account instead.' };
  const { rows } = await query('SELECT * FROM users WHERE username = $1', [username]);
  const user = rows[0];
  const ok = await verifyPassword(password, user?.password_hash || DUMMY_HASH);
  // With Tavvi.app only, the recovery address lets administrators in with their password here, and nobody else.
  if (!user || !ok || !user.is_active || (tavviOnly && !user.is_admin)) return { error: 'Wrong username or password' };
  // Someone who signed themselves up gets in only after confirming their email address (and, when an admin approves people, after that).
  if (!user.email_confirmed) return { error: 'Confirm your email address first: use the link in the email we sent you.' };
  if (user.pending_approval) return { error: 'An administrator has not approved your account yet. You will get an email when they do.' };
  if (user.totp_enabled) {
    if (passkey) {
      if (await checkPasskey(user, passkey, host)) return { user };
      return { error: "That passkey didn't work. Try again, or use a code.", twoFactorRequired: true, passkeyOptions: await passkeySignInOptions(user, host) };
    }
    if (!code) {
      const passkeyOptions = await passkeySignInOptions(user, host);
      return { error: passkeyOptions ? 'Use your passkey, or enter a code from your authenticator app' : 'Enter the code from your authenticator app', twoFactorRequired: true, passkeyOptions };
    }
    const used = await checkSecondStep(user, code);
    if (!used) return { error: "That code isn't right. Check the app and try again.", twoFactorRequired: true };
    if (used === 'recovery') await audit(user, 'auth.recovery_code_used', { target: user.username, ip });
  }
  return { user };
}

api.post('/api/auth/login', async (req) => {
  const { body, ip } = req;
  const { user, error, twoFactorRequired, passkeyOptions } = await checkSignIn({ ...body, ip, host: req.headers.host });
  // An error status, so a copy of the app from before two-step sign-in shows the message rather than signing in.
  if (twoFactorRequired) return { status: 401, body: { error, twoFactorRequired: true, passkey: passkeyOptions || undefined } };
  if (error) throw new HttpError(401, error);
  // During maintenance only admins get in.
  if (maintenanceOn() && !user.is_admin) return { status: 503, body: { error: maintenanceMessage(), maintenance: true } };
  return { token: await startSession(user, req), user: publicUser(user) };
});

/** What the sign-in screen can offer on this server. */
api.get('/api/auth/options', async () => ({
  passwordReset: mailConfigured() && feature('passwordReset'),
  signup: selfSignupOpen() && mailConfigured(),
  signIn: signInMode(),
  altcha: altchaForApp(),
  maintenance: maintenanceOn() ? maintenanceMessage() : null,
}));

// ───────────────────────── Password reset by email ─────────────────────────
// For accounts whose username is an email address, or that have an email address saved. The reply never says whether the account exists.

api.post('/api/auth/forgot', async ({ body, ip }) => {
  if (signInMode() === 'tavvi') throw new HttpError(404, 'People sign in with Tavvi.app here. Reset your password at tavvi.app.');
  if (!mailConfigured() || !feature('passwordReset')) throw new HttpError(404, "Password reset by email isn't set up on this server. Ask your administrator.");
  await limitAttempts(`forgot:${ip}`, RESET_IP_LIMIT);
  const robot = await verifyAltcha(body.altcha, 'forgot');
  if (!robot.ok) { noteRefusal('forgot', robot.reason, ip); throw new HttpError(400, 'The check that you are a person did not go through. Try again in a moment.'); }
  const username = str(body.username, 100).trim().toLowerCase();
  const { rows } = await query('SELECT * FROM users WHERE username = $1 AND is_active AND email_confirmed AND NOT pending_approval', [username]);
  const user = rows[0];
  const to = user && resetAddress(user);
  if (to && (await hit(`forgot-user:${user.id}`, RESET_USER_LIMIT.windowMs)) <= RESET_USER_LIMIT.limit) {
    const token = crypto.randomBytes(32).toString('base64url');
    await query(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1,$2, now() + make_interval(mins => $3))`,
      [sha256(token), user.id, RESET_TTL_MINUTES]);
    await audit(null, 'auth.password_reset_request', { target: user.username, ip });
    // Not awaited, so a slow mail server doesn't give away that there was an account to email.
    sendBranded({
      to, subject: 'Reset your Mileage Tracker password', heading: 'Reset your password',
      paragraphs: [`Someone asked to reset the password for ${user.username} on Mileage Tracker.`, `The link works once, for ${RESET_TTL_MINUTES} minutes.`, "If that wasn't you, ignore this email and your password stays as it is."],
      button: { label: 'Choose a new password', url: `${appUrl()}/#reset?token=${token}` },
      reason: 'You get it because a password reset was asked for on your account.',
    }).catch((e) => { console.error('Could not send the password reset email:', e.message); logError('job', e, { job: 'password reset email' }); });
  }
  return { ok: true };
});

api.post('/api/auth/reset', async ({ body, ip }) => {
  await limitAttempts(`reset:${ip}`, RESET_IP_LIMIT);
  checkPassword(body.newPassword);
  const user = await withTx(async (c) => {
    const { rows } = await c.query(
      `DELETE FROM password_resets r USING users u
       WHERE r.token_hash=$1 AND r.expires_at > now() AND r.purpose IN ('reset', 'invite') AND u.id = r.user_id AND u.is_active RETURNING u.*, r.purpose`, [sha256(body.token)]);
    if (!rows[0]) {
      throw new HttpError(400, body.invite
        ? 'That invite link has expired or already been used. Ask your administrator to send a new one.'
        : 'That reset link has expired or already been used. Ask for a new one.');
    }
    // Any other outstanding links stop working too, and every device is signed out.
    await c.query('DELETE FROM password_resets WHERE user_id=$1', [rows[0].id]);
    await c.query(
      `UPDATE users SET password_hash=$1, token_version=token_version+1, must_change_password=false, invited_at=NULL, updated_at=now() WHERE id=$2`,
      [await hashPassword(String(body.newPassword)), rows[0].id]);
    return rows[0];
  });
  const invite = user.purpose === 'invite';
  if (invite) import('./signup.js').then((m) => m.sendWelcome(user)).catch(() => {});
  await audit(user, invite ? 'auth.invite_accepted' : 'auth.password_reset', { target: user.username, ip });
  return { ok: true, invite, username: invite ? user.username : undefined };
});

api.get('/api/auth/me', async (req) => ({ user: publicUser(await authenticate(req)), currency: currency(), features: { ...features(), receiptAi: await receiptAiReady({ wait: false }) } }));

api.put('/api/auth/me', async (req) => {
  const me = await authenticate(req);
  const { rows } = await query(
    'UPDATE users SET display_name=$1, vehicle=$2, updated_at=now() WHERE id=$3 RETURNING *',
    [str(req.body.displayName ?? me.display_name), str(req.body.vehicle ?? me.vehicle), me.id]
  );
  // A new name goes to their Tavvi.app account too, when they have one.
  const { sendProfile } = await import('./tavvi.js');
  const tavvi = rows[0].display_name !== me.display_name ? await sendProfile(rows[0]) : { sent: false };
  return { user: publicUser(rows[0]), tavvi };
});

api.post('/api/auth/password', async (req) => {
  const me = await authenticate(req);
  if (!(await verifyPassword(String(req.body.currentPassword || ''), me.password_hash))) {
    throw new HttpError(400, 'Current password is wrong');
  }
  checkPassword(req.body.newPassword);
  if (String(req.body.newPassword) === String(req.body.currentPassword)) {
    throw new HttpError(400, 'Choose a new password that is different from the current one');
  }
  // Bumping token_version signs out every other device; this one gets a fresh token.
  const { rows } = await query(
    `UPDATE users SET password_hash=$1, token_version=token_version+1, must_change_password=false, updated_at=now()
     WHERE id=$2 RETURNING *`,
    [await hashPassword(String(req.body.newPassword)), me.id]
  );
  await audit(me, 'auth.password_change', { target: me.username, ip: req.ip });
  return { token: await keepThisSession(rows[0], me, req), user: publicUser(rows[0]) };
});

/** After token_version went up: a fresh token for this device, which stays in the list of sessions. */
async function keepThisSession(user, me, req) {
  if (!me.session_id) return startSession(user, req);
  await query('UPDATE sessions SET token_version=$2 WHERE id=$1', [me.session_id, user.token_version]);
  return signToken(user, me.session_id);
}

// ───────────────────────── Signed-in devices ─────────────────────────

/** This person's signed-in devices, newest first. Sessions from before a password change don't count. */
api.get('/api/auth/sessions', async (req) => {
  const me = await authenticate(req);
  const { rows } = await query(
    `SELECT id, device, ip, created_at, last_seen_at FROM sessions
     WHERE user_id=$1 AND revoked_at IS NULL AND token_version=$2 AND created_at > now() - make_interval(days => $3)
     ORDER BY last_seen_at DESC`, [me.id, me.token_version, SESSION_DAYS]);
  return {
    sessions: rows.map((s) => ({ id: s.id, device: s.device, ip: s.ip, signedInAt: s.created_at, lastSeenAt: s.last_seen_at, current: s.id === me.session_id })),
    // Signed in before devices were recorded: they can't be listed, but "Sign out other devices" covers them.
    olderSignIns: !me.session_id,
  };
});

api.delete('/api/auth/sessions/:id', async (req) => {
  const me = await authenticate(req);
  if (req.params.id === me.session_id) throw new HttpError(400, 'Use Sign out to sign out this device');
  if (!UUID_RE.test(req.params.id)) throw new HttpError(404, 'That device is already signed out');
  const { rows } = await query(
    'UPDATE sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING device', [req.params.id, me.id]);
  if (!rows[0]) throw new HttpError(404, 'That device is already signed out');
  await audit(me, 'auth.sign_out_device', { target: me.username, detail: { device: rows[0].device }, ip: req.ip });
  return { ok: true };
});

/** Sign out everywhere else, including devices signed in before they were recorded. This one stays signed in. */
api.post('/api/auth/sessions/sign-out-others', async (req) => {
  const me = await authenticate(req);
  const { rows } = await query('UPDATE users SET token_version=token_version+1, updated_at=now() WHERE id=$1 RETURNING *', [me.id]);
  await query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL AND id IS DISTINCT FROM $2', [me.id, me.session_id]);
  await audit(me, 'auth.sign_out_others', { target: me.username, ip: req.ip });
  return { token: await keepThisSession(rows[0], me, req), user: publicUser(rows[0]) };
});

/** This device signs out: its session ends on the server too. */
api.post('/api/auth/logout', async (req) => {
  const me = await authenticate(req).catch(() => null);
  if (me?.session_id) await query('UPDATE sessions SET revoked_at=now() WHERE id=$1', [me.session_id]);
  return { ok: true };
});

// ───────────────────────── Two-step sign-in ─────────────────────────

const RECOVERY_CODES = 10;
const needPassword = async (me, password) => {
  if (!hasPassword(me)) throw new HttpError(400, 'You sign in with Tavvi.app, so there is no password here');
  if (!(await verifyPassword(String(password || ''), me.password_hash))) throw new HttpError(400, 'That password is wrong');
};

/** Start setup: make a secret for the authenticator app. Nothing changes at sign-in until a code confirms it. */
api.post('/api/auth/2fa/setup', async (req) => {
  const me = await authenticate(req);
  if (me.totp_enabled) throw new HttpError(400, 'Two-step sign-in is already on');
  const secret = newSecret();
  await query('UPDATE users SET totp_secret=$1 WHERE id=$2', [secret, me.id]);
  return { secret, uri: otpauthUri(secret, me.username) };
});

api.post('/api/auth/2fa/enable', async (req) => {
  const me = await authenticate(req);
  if (me.totp_enabled) throw new HttpError(400, 'Two-step sign-in is already on');
  if (!me.totp_secret) throw new HttpError(400, 'Start setup again');
  await refuseIfOver(`2fa:${me.id}`, CODE_LIMIT);
  const step = verifyCode(me.totp_secret, req.body.code);
  if (step === null) {
    await hit(`2fa:${me.id}`, CODE_LIMIT.windowMs);
    throw new HttpError(400, "That code isn't right. Check the app and try again.");
  }
  // Shown once. Formatted like abcd-efgh-ijkl; stored as hashes of the letters and digits only.
  const codes = Array.from({ length: RECOVERY_CODES }, () => crypto.randomBytes(8).toString('hex').slice(0, 12));
  const { rows } = await query(
    'UPDATE users SET totp_enabled=true, totp_last_step=$1, recovery_codes=$2::jsonb, updated_at=now() WHERE id=$3 RETURNING *',
    [step, JSON.stringify(codes.map(sha256)), me.id]);
  await audit(me, 'auth.2fa_enable', { target: me.username, ip: req.ip });
  return { user: publicUser(rows[0]), recoveryCodes: codes.map((c) => c.match(/.{4}/g).join('-')) };
});

// ───────────────────────── Passkeys: manage ─────────────────────────
// A passkey takes the place of the authenticator code, so two-step sign-in has to be on (it also gives recovery codes).

const passkeyOut = (r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at });

api.get('/api/auth/passkeys', async (req) => {
  const me = await authenticate(req);
  const { rows } = await query('SELECT * FROM passkeys WHERE user_id=$1 ORDER BY created_at', [me.id]);
  return { passkeys: rows.map(passkeyOut) };
});

api.post('/api/auth/passkeys/options', async (req) => {
  const me = await authenticate(req);
  if (!me.totp_enabled) throw new HttpError(400, 'Turn on two-step sign-in first');
  const { rows } = await query('SELECT credential_id FROM passkeys WHERE user_id=$1', [me.id]);
  return {
    challenge: await newPasskeyChallenge(me.id, 'register'),
    rp: { id: rpIdFor(req.headers.host), name: 'Mileage Tracker' },
    user: { id: Buffer.from(me.id).toString('base64url'), name: me.username, displayName: me.display_name || me.username },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    attestation: 'none', timeout: 120000,
    excludeCredentials: rows.map((r) => ({ type: 'public-key', id: r.credential_id })),
  };
});

api.post('/api/auth/passkeys', async (req) => {
  const me = await authenticate(req);
  if (!me.totp_enabled) throw new HttpError(400, 'Turn on two-step sign-in first');
  const { passkey } = req.body;
  try {
    const challenge = await takePasskeyChallenge(me.id, 'register', passkey);
    const made = verifyRegistration(passkey, { challenge, rpId: rpIdFor(req.headers.host) });
    const { rows } = await query(
      `INSERT INTO passkeys (user_id, credential_id, public_key, counter, name) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (credential_id) DO NOTHING RETURNING *`,
      [me.id, made.credentialId, made.publicKey, made.counter, str(req.body.name, 60).trim() || 'Passkey']);
    if (!rows[0]) throw new HttpError(400, 'That passkey is already registered');
    await audit(me, 'auth.passkey_add', { target: me.username, ip: req.ip });
    return passkeyOut(rows[0]);
  } catch (e) {
    if (e instanceof PasskeyError) throw new HttpError(400, e.message);
    throw e;
  }
});

api.delete('/api/auth/passkeys/:id', async (req) => {
  const me = await authenticate(req);
  await needPassword(me, req.body?.password);
  if (!UUID_RE.test(req.params.id)) throw new HttpError(404, 'Passkey not found');
  const { rows } = await query('DELETE FROM passkeys WHERE id=$1 AND user_id=$2 RETURNING id', [req.params.id, me.id]);
  if (!rows[0]) throw new HttpError(404, 'Passkey not found');
  await audit(me, 'auth.passkey_remove', { target: me.username, ip: req.ip });
  return { ok: true };
});

api.post('/api/auth/2fa/disable', async (req) => {
  const me = await authenticate(req);
  await needPassword(me, req.body.password);
  const { rows } = await query(
    `UPDATE users SET totp_enabled=false, totp_secret=NULL, totp_last_step=0, recovery_codes='[]'::jsonb, updated_at=now()
     WHERE id=$1 RETURNING *`, [me.id]);
  await query('DELETE FROM passkeys WHERE user_id=$1', [me.id]);
  await clearAttempts(`2fa:${me.id}`);
  if (me.totp_enabled) await audit(me, 'auth.2fa_disable', { target: me.username, ip: req.ip });
  return { user: publicUser(rows[0]) };
});

// ───────────────────────── User administration ─────────────────────────

async function otherActiveAdmins(id) {
  const { rows } = await query('SELECT count(*)::int AS n FROM users WHERE is_admin AND is_active AND id <> $1', [id]);
  return rows[0].n;
}
async function findUser(id) {
  if (!UUID_RE.test(id)) throw new HttpError(404, 'User not found');
  const { rows } = await query('SELECT * FROM users WHERE id=$1', [id]);
  if (!rows[0]) throw new HttpError(404, 'User not found');
  return rows[0];
}

api.get('/api/users', async (req) => {
  await authenticateAdmin(req);
  const { rows } = await query(`
    SELECT u.*,
      (SELECT count(*)::int FROM trips t WHERE t.user_id=u.id AND NOT t.deleted) AS trip_count,
      (SELECT max(trip_date) FROM trips t WHERE t.user_id=u.id AND NOT t.deleted) AS last_trip
    FROM users u ORDER BY u.username`);
  return { users: rows.map((u) => ({ ...publicUser(u), tripCount: u.trip_count, lastTrip: u.last_trip })) };
});

api.post('/api/users', async (req) => {
  const me = await authenticateAdmin(req);
  const b = req.body;
  const username = str(b.username, 100).trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw new HttpError(400, 'Use an email address or a username of letters, numbers and . _ -');
  checkPassword(b.password);
  const email = cleanEmail(b.email);
  try {
    const vehicle = str(b.vehicle).trim();
    const user = await withTx(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO users (username, display_name, password_hash, is_admin, vehicle, must_change_password, email)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [username, str(b.displayName) || username, await hashPassword(String(b.password)), !!b.isAdmin, vehicle,
         b.mustChangePassword !== false, email || null]
      );
      if (vehicle) {
        await c.query('INSERT INTO vehicles (id, user_id, name, client_updated_at) VALUES ($1,$2,$3,now())', [randomUUID(), rows[0].id, vehicle]);
      }
      return rows[0];
    });
    await audit(me, 'user.create', { target: user.username, detail: { admin: user.is_admin }, ip: req.ip });
    return { status: 201, body: { user: publicUser(user) } };
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'That username is already taken');
    throw e;
  }
});

// ───────────────────────── Invite by email ─────────────────────────

const INVITE_DAYS = 7;

/** Email someone a link to choose their password. Any earlier link for them stops working. */
async function sendInvite(user, admin) {
  const token = crypto.randomBytes(32).toString('base64url');
  await query("DELETE FROM password_resets WHERE user_id=$1 AND purpose='invite'", [user.id]);
  await query(`INSERT INTO password_resets (token_hash, user_id, expires_at, purpose) VALUES ($1,$2, now() + make_interval(days => $3), 'invite')`,
    [sha256(token), user.id, INVITE_DAYS]);
  await sendBranded({
    to: user.username, subject: 'You have been invited to Mileage Tracker', heading: 'You have been invited',
    paragraphs: [`${admin.display_name || admin.username} has set up a Mileage Tracker account for you, to log business mileage and fuel and make claim PDFs.`,
      `Choose your password with the button (it works once, for ${INVITE_DAYS} days). You then sign in as ${user.username}. On a phone, use Add to Home Screen to install the app.`],
    button: { label: 'Choose your password', url: `${appUrl()}/#invite?token=${token}` },
    reason: `You get it because ${admin.display_name || admin.username} invited this address.`,
  });
}
const needInvites = () => {
  if (!feature('invites')) throw new HttpError(404, 'Invite by email is switched off on this server');
  if (!mailConfigured()) throw new HttpError(400, 'Set up email first (Settings, Site settings): invites are sent by email');
};

api.post('/api/users/invite', async (req) => {
  const me = await authenticateAdmin(req);
  needInvites();
  const b = req.body;
  const username = str(b.username, 100).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username) || !USERNAME_RE.test(username)) throw new HttpError(400, 'Enter their email address');
  let user;
  try {
    const vehicle = str(b.vehicle).trim();
    user = await withTx(async (c) => {
      // A random password nobody knows: the account can't be signed in to until the invite is accepted.
      const { rows } = await c.query(
        `INSERT INTO users (username, display_name, password_hash, is_admin, vehicle, must_change_password, invited_at)
         VALUES ($1,$2,$3,$4,$5,false,now()) RETURNING *`,
        [username, str(b.displayName) || username, await hashPassword(crypto.randomBytes(24).toString('hex')), !!b.isAdmin, vehicle]);
      if (vehicle) await c.query('INSERT INTO vehicles (id, user_id, name, client_updated_at) VALUES ($1,$2,$3,now())', [randomUUID(), rows[0].id, vehicle]);
      return rows[0];
    });
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'There is already an account with that email address');
    throw e;
  }
  try {
    await sendInvite(user, me);
  } catch (e) {
    await audit(me, 'user.invite', { target: user.username, detail: { admin: user.is_admin, emailed: false }, ip: req.ip });
    throw new HttpError(502, `The account was made, but the invite couldn't be sent: ${e.message}. Try Send the invite again.`);
  }
  await audit(me, 'user.invite', { target: user.username, detail: { admin: user.is_admin, emailed: true }, ip: req.ip });
  return { status: 201, body: { user: publicUser(user) } };
});

api.post('/api/users/:id/invite', async (req) => {
  const me = await authenticateAdmin(req);
  needInvites();
  const u = await findUser(req.params.id);
  if (!u.invited_at) throw new HttpError(400, `${u.username} has already accepted their invite`);
  try { await sendInvite(u, me); } catch (e) { throw new HttpError(502, `The invite couldn't be sent: ${e.message}`); }
  await audit(me, 'user.invite_resent', { target: u.username, ip: req.ip });
  return { ok: true };
});

api.patch('/api/users/:id', async (req) => {
  const me = await authenticateAdmin(req);
  const u = await findUser(req.params.id);
  const b = req.body;
  const isAdmin = b.isAdmin === undefined ? u.is_admin : !!b.isAdmin;
  const isActive = b.isActive === undefined ? u.is_active : !!b.isActive;
  if (u.is_admin && u.is_active && (!isAdmin || !isActive) && (await otherActiveAdmins(u.id)) === 0) {
    throw new HttpError(400, 'There must always be at least one active admin');
  }
  if (u.id === me.id && !isActive) throw new HttpError(400, "You can't disable your own account");

  let hash = u.password_hash;
  let bump = 0;
  if (b.password) {
    checkPassword(b.password);
    hash = await hashPassword(String(b.password));
    bump = 1;
  }
  if (u.is_active && !isActive) bump = 1; // disabling signs them out everywhere
  // For someone who has lost their authenticator app and recovery codes.
  const resetTwoStep = !!b.resetTwoFactor && u.totp_enabled;
  const email = b.email === undefined ? u.email || '' : cleanEmail(b.email);

  const { rows } = await query(
    `UPDATE users SET display_name=$1, vehicle=$2, is_admin=$3, is_active=$4, password_hash=$5,
       token_version=token_version+$6, must_change_password = must_change_password OR $8,
       invited_at = CASE WHEN $5 <> password_hash THEN NULL ELSE invited_at END,
       totp_enabled = totp_enabled AND NOT $9, totp_secret = CASE WHEN $9 THEN NULL ELSE totp_secret END,
       recovery_codes = CASE WHEN $9 THEN '[]'::jsonb ELSE recovery_codes END,
       email=$10, updated_at=now() WHERE id=$7 RETURNING *`,
    [str(b.displayName ?? u.display_name), str(b.vehicle ?? u.vehicle), isAdmin, isActive, hash, bump, u.id,
     !!b.password && u.id !== me.id, resetTwoStep, email || null]
  );
  if (resetTwoStep) {
    await query('DELETE FROM passkeys WHERE user_id=$1', [u.id]);
    await clearAttempts(`2fa:${u.id}`);
  }
  const changes = [
    b.password && 'password reset',
    resetTwoStep && 'two-step sign-in turned off',
    isAdmin !== u.is_admin && (isAdmin ? 'made an admin' : 'no longer an admin'),
    isActive !== u.is_active && (isActive ? 'sign-in allowed' : 'sign-in blocked'),
    rows[0].display_name !== u.display_name && 'name changed',
    email !== (u.email || '') && (email ? 'email address changed' : 'email address removed'),
  ].filter(Boolean);
  if (changes.length) await audit(me, 'user.update', { target: u.username, detail: { changes }, ip: req.ip });
  return { user: publicUser(rows[0]) };
});

api.delete('/api/users/:id', async (req) => {
  const me = await authenticateAdmin(req);
  const u = await findUser(req.params.id);
  if (u.id === me.id) throw new HttpError(400, "You can't delete your own account");
  if (u.is_admin && u.is_active && (await otherActiveAdmins(u.id)) === 0) {
    throw new HttpError(400, 'There must always be at least one active admin');
  }
  await query('DELETE FROM users WHERE id=$1', [u.id]); // cascades to trips and rates
  await audit(me, 'user.delete', { target: u.username, ip: req.ip });
  return { ok: true };
});

// ───────────────────────── Sync ─────────────────────────

const MAX_BATCH = 2000;
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const isDate = (v) => typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(v));
const isoOrNull = (v) => { const t = Date.parse(v); return Number.isNaN(t) ? null : new Date(t).toISOString(); };
const finite = (v, max) => v === null || (Number.isFinite(v) && v >= 0 && v <= max);

// undefined = a device that doesn't know about vehicles yet (keep what's stored); null = no vehicle.
const vehicleRef = (v) => (v === undefined ? undefined : v === null || v === '' ? null : typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : false);

function cleanVehicle(v) {
  if (!v || !UUID_RE.test(v.id)) return null;
  const name = str(v.name).trim();
  const updatedAt = isoOrNull(v.updatedAt);
  if (!name || !updatedAt) return null;
  return { id: v.id.toLowerCase(), name, deleted: !!v.deleted, updatedAt };
}

function cleanTrip(t) {
  if (!t || !UUID_RE.test(t.id) || !isDate(t.tripDate)) return null;
  const vehicleId = vehicleRef(t.vehicleId);
  if (vehicleId === false) return null;
  const miles = num(t.miles);
  const rate = num(t.rateOverridePence);
  const so = num(t.startOdometer);
  const eo = num(t.endOdometer);
  const updatedAt = isoOrNull(t.updatedAt);
  if (miles === null || !finite(miles, 100000) || !finite(rate, 100000) || !finite(so, 1e8) || !finite(eo, 1e8)) return null;
  if (!updatedAt) return null;
  return {
    id: t.id.toLowerCase(), tripDate: t.tripDate, description: str(t.description, 500),
    startOdometer: so, endOdometer: eo, miles, rateOverridePence: rate, vehicleId, deleted: !!t.deleted, updatedAt,
  };
}

function cleanRate(p) {
  if (!p || !UUID_RE.test(p.id) || !isDate(p.startDate)) return null;
  if (p.endDate && (!isDate(p.endDate) || p.endDate < p.startDate)) return null;
  const pence = num(p.pencePerMile);
  const updatedAt = isoOrNull(p.updatedAt);
  if (pence === null || !finite(pence, 100000) || !updatedAt) return null;
  return {
    id: p.id.toLowerCase(), label: str(p.label), pencePerMile: pence, startDate: p.startDate,
    endDate: p.endDate || null, deleted: !!p.deleted, updatedAt,
  };
}

function cleanFuel(f) {
  if (!f || !UUID_RE.test(f.id) || !isDate(f.purchaseDate)) return null;
  const amount = num(f.amountPence);
  const litres = num(f.litres);
  const odo = num(f.odometer);
  const updatedAt = isoOrNull(f.updatedAt);
  if (amount === null || !Number.isInteger(amount) || !finite(amount, 10_000_000)) return null;
  if (!finite(litres, 10000) || !finite(odo, 1e8) || !updatedAt) return null;
  const ids = Array.isArray(f.receiptIds) ? f.receiptIds : [];
  if (ids.length > 20 || !ids.every((x) => typeof x === 'string' && UUID_RE.test(x))) return null;
  const vehicleId = vehicleRef(f.vehicleId);
  if (vehicleId === false) return null;
  return {
    id: f.id.toLowerCase(), purchaseDate: f.purchaseDate, amountPence: amount, litres, odometer: odo,
    description: str(f.description, 300), receiptIds: ids.map((x) => x.toLowerCase()),
    vehicleId, deleted: !!f.deleted, updatedAt,
  };
}

const fuelOut = (f) => ({
  id: f.id, purchaseDate: f.purchase_date, amountPence: f.amount_pence, litres: f.litres, odometer: f.odometer,
  description: f.description, receiptIds: f.receipt_ids || [], vehicleId: f.vehicle_id, deleted: f.deleted,
  updatedAt: new Date(f.client_updated_at).toISOString(),
});

const tripOut = (t) => ({
  id: t.id, tripDate: t.trip_date, description: t.description, startOdometer: t.start_odometer,
  endOdometer: t.end_odometer, miles: t.miles, rateOverridePence: t.rate_override_pence,
  vehicleId: t.vehicle_id, deleted: t.deleted, updatedAt: new Date(t.client_updated_at).toISOString(),
});
const vehicleOut = (v) => ({
  id: v.id, name: v.name, deleted: v.deleted, updatedAt: new Date(v.client_updated_at).toISOString(),
});
const rateOut = (p) => ({
  id: p.id, label: p.label, pencePerMile: p.pence_per_mile, startDate: p.start_date, endDate: p.end_date,
  deleted: p.deleted, updatedAt: new Date(p.client_updated_at).toISOString(),
});

/**
 * Two-way sync.
 *   Request: { epoch, cursor, trips, rates, fuel, vehicles }  — this device's unsynced changes
 *   Reply:   { epoch, reset, cursor, trips, rates, fuel, vehicles, rejected } — everything changed on the server after `cursor`
 * Conflicts: the most recent edit wins (by the editing device's updatedAt). Deletes are tombstones
 * (deleted=true) so other devices find out. `reset` means the server was restored from a backup:
 * the device should throw away its synced copy and keep only what this reply contains.
 */
api.post('/api/sync', async (req) => {
  const me = await authenticate(req);
  const inTrips = Array.isArray(req.body.trips) ? req.body.trips : [];
  const inRates = Array.isArray(req.body.rates) ? req.body.rates : [];
  const inFuel = Array.isArray(req.body.fuel) ? req.body.fuel : [];
  const inVehicles = Array.isArray(req.body.vehicles) ? req.body.vehicles : [];
  if (inTrips.length + inRates.length + inFuel.length + inVehicles.length > MAX_BATCH) throw new HttpError(413, `Send at most ${MAX_BATCH} changes per sync`);
  let cursor = Math.max(0, Math.floor(Number(req.body.cursor) || 0));
  const rejected = [];
  const added = { trips: 0, fuel: 0 };

  const out = await withTx(async (c) => {
    // Serialise syncs per user so the pull cursor can never skip a row committed out of order.
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [me.id]);
    const settings = req.body.periodSettings;
    if (settings) {
      if (!settings.days || typeof settings.days !== 'object' || Array.isArray(settings.days) || !Number.isFinite(Date.parse(settings.updatedAt)) || Object.entries(settings.days).length > 2400 ||
          Object.entries(settings.days).some(([key, value]) => !/^(fuel|mileage):[0-9]{4}-(0[1-9]|1[0-2])$/.test(key) || !Number.isInteger(value) || value < 1 || value > 31)) {
        throw new HttpError(400, 'Invalid monthly report dates');
      }
      await c.query(`INSERT INTO report_settings (user_id, days, updated_at) VALUES ($1,$2,$3)
        ON CONFLICT (user_id) DO UPDATE SET days=EXCLUDED.days, updated_at=EXCLUDED.updated_at
        WHERE report_settings.updated_at < EXCLUDED.updated_at`, [me.id, JSON.stringify(settings.days), settings.updatedAt]);
    }
    const prefs = await c.query('SELECT days, updated_at FROM report_settings WHERE user_id=$1', [me.id]);
    const periodSettings = prefs.rows[0] ? { days: prefs.rows[0].days, updatedAt: new Date(prefs.rows[0].updated_at).toISOString() } : null;
    const { rows: [{ value: epoch }] } = await c.query("SELECT value FROM meta WHERE key='data_epoch'");
    const reset = req.body.epoch !== epoch;
    if (reset) cursor = 0;

    for (const raw of inVehicles) {
      const v = cleanVehicle(raw);
      if (!v) { rejected.push({ kind: 'vehicle', id: raw?.id ?? null }); continue; }
      await c.query(
        `INSERT INTO vehicles (id,user_id,name,deleted,client_updated_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (id) DO UPDATE SET
           name=EXCLUDED.name, deleted=EXCLUDED.deleted, client_updated_at=EXCLUDED.client_updated_at,
           server_seq=nextval('sync_seq')
         WHERE vehicles.user_id = EXCLUDED.user_id
           AND EXCLUDED.client_updated_at >= vehicles.client_updated_at`,
        [v.id, me.id, v.name, v.deleted, v.updatedAt]
      );
    }
    for (const raw of inRates) {
      const p = cleanRate(raw);
      if (!p) { rejected.push({ kind: 'rate', id: raw?.id ?? null }); continue; }
      await c.query(
        `INSERT INTO rate_periods (id,user_id,label,pence_per_mile,start_date,end_date,deleted,client_updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET
           label=EXCLUDED.label, pence_per_mile=EXCLUDED.pence_per_mile, start_date=EXCLUDED.start_date,
           end_date=EXCLUDED.end_date, deleted=EXCLUDED.deleted, client_updated_at=EXCLUDED.client_updated_at,
           server_seq=nextval('sync_seq')
         WHERE rate_periods.user_id = EXCLUDED.user_id
           AND EXCLUDED.client_updated_at >= rate_periods.client_updated_at`,
        [p.id, me.id, p.label, p.pencePerMile, p.startDate, p.endDate, p.deleted, p.updatedAt]
      );
    }
    for (const raw of inTrips) {
      const t = cleanTrip(raw);
      if (!t) { rejected.push({ kind: 'trip', id: raw?.id ?? null }); continue; }
      const saved = await c.query(
        `INSERT INTO trips (id,user_id,trip_date,description,start_odometer,end_odometer,miles,rate_override_pence,deleted,client_updated_at,vehicle_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET
           vehicle_id=CASE WHEN $12 THEN EXCLUDED.vehicle_id ELSE trips.vehicle_id END,
           trip_date=EXCLUDED.trip_date, description=EXCLUDED.description,
           start_odometer=EXCLUDED.start_odometer, end_odometer=EXCLUDED.end_odometer, miles=EXCLUDED.miles,
           rate_override_pence=EXCLUDED.rate_override_pence, deleted=EXCLUDED.deleted,
           client_updated_at=EXCLUDED.client_updated_at, server_seq=nextval('sync_seq')
         WHERE trips.user_id = EXCLUDED.user_id
           AND EXCLUDED.client_updated_at >= trips.client_updated_at
         RETURNING (xmax = 0) AS added`,
        [t.id, me.id, t.tripDate, t.description, t.startOdometer, t.endOdometer, t.miles,
         t.rateOverridePence, t.deleted, t.updatedAt, t.vehicleId ?? null, t.vehicleId !== undefined]
      );
      if (saved.rows[0]?.added && !t.deleted) added.trips++;
    }

    for (const raw of inFuel) {
      const f = cleanFuel(raw);
      if (!f) { rejected.push({ kind: 'fuel', id: raw?.id ?? null }); continue; }
      const saved = await c.query(
        `INSERT INTO fuel_purchases (id,user_id,purchase_date,amount_pence,litres,odometer,description,receipt_ids,deleted,client_updated_at,vehicle_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET
           vehicle_id=CASE WHEN $12 THEN EXCLUDED.vehicle_id ELSE fuel_purchases.vehicle_id END,
           purchase_date=EXCLUDED.purchase_date, amount_pence=EXCLUDED.amount_pence, litres=EXCLUDED.litres,
           odometer=EXCLUDED.odometer, description=EXCLUDED.description, receipt_ids=EXCLUDED.receipt_ids,
           deleted=EXCLUDED.deleted, client_updated_at=EXCLUDED.client_updated_at, server_seq=nextval('sync_seq')
         WHERE fuel_purchases.user_id = EXCLUDED.user_id
           AND EXCLUDED.client_updated_at >= fuel_purchases.client_updated_at
         RETURNING (xmax = 0) AS added`,
        [f.id, me.id, f.purchaseDate, f.amountPence, f.litres, f.odometer, f.description,
         JSON.stringify(f.receiptIds), f.deleted, f.updatedAt, f.vehicleId ?? null, f.vehicleId !== undefined]
      );
      if (saved.rows[0]?.added && !f.deleted) added.fuel++;
    }

    const trips = await c.query('SELECT * FROM trips WHERE user_id=$1 AND server_seq > $2 ORDER BY server_seq', [me.id, cursor]);
    const fuel = await c.query('SELECT * FROM fuel_purchases WHERE user_id=$1 AND server_seq > $2 ORDER BY server_seq', [me.id, cursor]);
    const rates = await c.query('SELECT * FROM rate_periods WHERE user_id=$1 AND server_seq > $2 ORDER BY server_seq', [me.id, cursor]);
    const vehicles = await c.query('SELECT * FROM vehicles WHERE user_id=$1 AND server_seq > $2 ORDER BY server_seq', [me.id, cursor]);
    const next = Math.max(cursor, ...[...trips.rows, ...rates.rows, ...fuel.rows, ...vehicles.rows].map((x) => Number(x.server_seq)));
    return {
      epoch, reset, cursor: next, periodSettings,
      trips: trips.rows.map(tripOut), rates: rates.rows.map(rateOut), fuel: fuel.rows.map(fuelOut),
      vehicles: vehicles.rows.map(vehicleOut),
    };
  });
  count('journeys_added', added.trips);
  count('fuel_added', added.fuel);
  return { ...out, rejected };
});

// ───────────────────────── Errors in the app on a device ─────────────────────────

/** The app reports its own crashes here so an admin can see them. Too many from one person are dropped. */
api.post('/api/errors', async (req) => {
  const me = await authenticate(req);
  if ((await hit(`errors:${me.id}`, 60 * MINUTES)) > 30) return { ok: true };
  const b = req.body;
  await logError('app', { message: str(b.message, 500), stack: str(b.stack, 4000) }, {
    user: me.username, version: str(b.version, 20), page: str(b.page, 100), device: str(req.headers['user-agent'], 300),
  });
  return { ok: true };
});

// ───────────────────────── Receipt files ─────────────────────────
// Uploaded separately from sync (photos are big). The id is chosen on the phone, so a retry is harmless.

const FILE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']);
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

api.put('/api/files/:id', async (req) => {
  const me = await authenticate(req);
  const id = String(req.params.id).toLowerCase();
  if (!UUID_RE.test(id)) throw new HttpError(400, 'Bad file id');
  const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!FILE_TYPES.has(mime)) throw new HttpError(415, 'Receipts must be a photo (JPEG, PNG, WebP, HEIC) or a PDF');
  const data = req.rawBody;
  if (!data?.length) throw new HttpError(400, 'Empty file');
  const { rows } = await query(
    `INSERT INTO receipt_files (id, user_id, mime, size_bytes, data) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [id, me.id, mime, data.length, data]
  );
  if (!rows.length) {
    const { rows: ex } = await query('SELECT user_id FROM receipt_files WHERE id=$1', [id]);
    if (ex[0]?.user_id !== me.id) throw new HttpError(409, 'File id already in use');
  }
  return { ok: true, id };
});

// "Read it with AI" on the receipt review sheet: the photo goes to Claude through the Knowledge Bank, and only
// the fields come back. Nothing is stored.
api.post('/api/receipts/read-ai', async (req) => {
  const me = await authenticate(req);
  if (!feature('receiptScan') || !feature('receiptAi')) throw new HttpError(403, 'Reading receipts with AI is switched off');
  const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!req.rawBody?.length) throw new HttpError(400, 'Send the receipt photo');
  if ((await hit(`receipt-ai:${me.id}`, 60 * 60 * 1000)) > 30) throw new HttpError(429, 'You have asked the AI to read a lot of receipts this hour. Try again later.');
  const out = await readReceipt(req.rawBody, mime);
  await audit(me, 'receipt.read_ai', { ip: req.ip });
  return out;
});

api.get('/api/files/:id', async (req, res) => {
  const me = await authenticate(req);
  const id = String(req.params.id).toLowerCase();
  if (!UUID_RE.test(id)) throw new HttpError(404, 'Not found');
  const { rows } = await query('SELECT mime, data FROM receipt_files WHERE id=$1 AND user_id=$2', [id, me.id]);
  if (!rows[0]) throw new HttpError(404, 'Receipt not found');
  sendBytes(res, rows[0].mime, rows[0].data);
  return undefined;
});

// ───────────────────────── Backups (admin) ─────────────────────────

async function findBackup(id) {
  const { rows } = await query("SELECT * FROM backups WHERE id=$1 AND status='ok'", [Number(id) || 0]);
  if (!rows[0]) throw new HttpError(404, 'Backup not found');
  return rows[0];
}

api.get('/api/backups', async (req) => {
  await authenticateAdmin(req);
  const { rows } = await query('SELECT * FROM backups ORDER BY created_at DESC, id DESC LIMIT 100');
  return {
    config: {
      defaultTargets: defaultTargets(), s3: s3Configured(), smb: smbConfigured(), localDir: BACKUP_DIR,
      schedule: backupSchedule(), keep: await getKeep(), maxKeep: MAX_KEEP, network: netdb.onNetwork(),
    },
    backups: rows.map((b) => ({
      id: b.id, filename: b.filename, target: b.target, location: b.location,
      sizeBytes: b.size_bytes === null ? null : Number(b.size_bytes), status: b.status, error: b.error,
      createdBy: b.created_by, createdAt: b.created_at,
    })),
  };
});

/** Change how many backups are kept in each place. Older ones are deleted straight away. */
api.put('/api/backups/settings', async (req) => {
  const me = await authenticateAdmin(req);
  const keep = Number(req.body.keep);
  if (!Number.isInteger(keep) || keep < 1 || keep > MAX_KEEP) throw new HttpError(400, `Keep between 1 and ${MAX_KEEP} backups`);
  return exclusive(async () => {
    const before = await getKeep();
    await setKeep(keep);
    const removed = await pruneBackups();
    if (keep !== before || removed) await audit(me, 'backup.settings', { detail: { keep, before, removed }, ip: req.ip });
    return { keep, removed };
  });
});

api.post('/api/backups', async (req) => {
  const me = await authenticateAdmin(req);
  let targets = Array.isArray(req.body.targets) ? req.body.targets.filter((t) => TARGETS.includes(t)) : [];
  if (!targets.length) targets = defaultTargets();
  return exclusive(async () => {
    const results = await runBackup({ targets, createdBy: me.username });
    await audit(me, 'backup.create', { target: results[0]?.filename || '', detail: { results: results.map((r) => `${r.target}: ${r.status}`) }, ip: req.ip });
    return { results };
  });
});

api.get('/api/backups/:id/download', async (req, res) => {
  const me = await authenticateAdmin(req);
  const b = await findBackup(req.params.id);
  const file = await fetchBackupFile(b);
  await audit(me, 'backup.download', { target: b.filename, ip: req.ip });
  try {
    await sendFile(res, file.path, b.filename);
  } finally {
    if (file.temp) await fsp.unlink(file.path).catch(() => {});
  }
  return undefined; // response already sent
});

/**
 * Remove an entry from the history, deleting its file if it has one. The entry goes even when the
 * file can't be deleted (say the S3 settings have changed since), so the list can always be tidied.
 */
api.delete('/api/backups/:id', async (req) => {
  const me = await authenticateAdmin(req);
  const { rows } = await query('SELECT * FROM backups WHERE id=$1', [Number(req.params.id) || 0]);
  const b = rows[0];
  if (!b) throw new HttpError(404, 'Backup not found');
  return exclusive(async () => {
    let fileError = null;
    if (b.status === 'ok' && b.target !== 'network') {
      try { await deleteBackupFile(b); } catch (e) { fileError = e.message; }
    }
    await query('DELETE FROM backups WHERE id=$1', [b.id]);
    if (b.status === 'ok') {
      await audit(me, 'backup.delete', { target: b.filename, detail: { place: b.target, ...(fileError ? { fileError } : {}) }, ip: req.ip });
    }
    return { ok: true, fileDeleted: b.status === 'ok' && !fileError, fileError };
  });
});

api.post('/api/backups/:id/restore', async (req) => {
  const me = await authenticateAdmin(req);
  if (req.body.confirm !== 'RESTORE') throw new HttpError(400, 'Type RESTORE to confirm');
  if (netdb.onNetwork()) throw new HttpError(409, NETWORK_RESTORE);
  const b = await findBackup(req.params.id);
  return exclusive(async () => {
    // Safety net: snapshot the current data first so a restore can itself be undone.
    // Nothing is deleted to make room for it: with a low limit that could be the very backup being restored.
    const pre = await runBackup({ targets: defaultTargets(), createdBy: `${me.username} (before restore)`, prune: false });
    if (!pre.some((r) => r.status === 'ok')) throw new HttpError(500, 'Could not take a safety backup, restore cancelled');
    await restoreBackup(b);
    await audit(me, 'backup.restore', { target: b.filename, ip: req.ip });
    return { ok: true };
  });
});


// ───────────────────────── Activity log (admin) ─────────────────────────

api.get('/api/audit', async (req) => {
  await authenticateAdmin(req);
  const before = Number(req.url.searchParams.get('before')) || null;
  const { rows } = await query(
    'SELECT id, at, actor, action, target, detail, ip FROM audit_log WHERE ($1::bigint IS NULL OR id < $1) ORDER BY id DESC LIMIT 101', [before]);
  return { entries: rows.slice(0, 100).map((r) => ({ ...r, id: Number(r.id) })), more: rows.length > 100 };
});

const archiveSwitchedOn = () => {
  if (!feature('reportArchive')) throw new HttpError(404, 'The report archive is switched off on this server');
};
// Personal report archives. Authentication and ownership are required on every operation.
const archiveMonthNow = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit' }).format(new Date());
api.get('/api/report-archives', async req => {
  const me = await authenticate(req);
  archiveSwitchedOn();
  const { rows } = await query('SELECT id, report_month AS month, filename, size_bytes AS size, created_at AS "createdAt" FROM report_archives WHERE user_id=$1 ORDER BY report_month DESC, created_at DESC', [me.id]);
  return { configured: s3Configured(), reports: rows };
});
api.post('/api/report-archives', async req => {
  const me = await authenticate(req);
  archiveSwitchedOn();
  if (!s3Configured()) throw new HttpError(503, 'S3 report storage is not configured');
  const { data, month, filename } = validateReportUpload(req.body, archiveMonthNow());
  const id = randomUUID();
  const key = reportObjectKey(me.id, id);
  await putReportObject(key, data);
  try {
    await query('INSERT INTO report_archives (id,user_id,report_month,filename,object_key,size_bytes) VALUES ($1,$2,$3,$4,$5,$6)', [id,me.id,month,filename,key,data.length]);
  } catch (err) { await deleteReportObject(key).catch(() => {}); throw err; }
  count('reports_archived');
  return { id };
});
async function ownedReport(req) {
  const me = await authenticate(req);
  archiveSwitchedOn();
  if (!UUID_RE.test(req.params.id)) throw new HttpError(404, 'Report not found');
  const { rows } = await query('SELECT * FROM report_archives WHERE id=$1 AND user_id=$2', [req.params.id, me.id]);
  if (!rows[0]) throw new HttpError(404, 'Report not found');
  return rows[0];
}
api.get('/api/report-archives/:id/download', async (req, res) => {
  const report = await ownedReport(req);
  const data = await getReportObject(report.object_key);
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${report.filename}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(data);
});
api.delete('/api/report-archives/:id', async req => {
  const report = await ownedReport(req);
  await deleteReportObject(report.object_key);
  await query('DELETE FROM report_archives WHERE id=$1 AND user_id=$2', [report.id, report.user_id]);
  return { ok: true };
});
