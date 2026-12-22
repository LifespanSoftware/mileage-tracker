// Passwords: scrypt. Sessions: HMAC-SHA256 signed tokens (JWT format). No external packages.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { query } from './db.js';
import { HttpError } from './http.js';
import { active, count } from './usage.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length,
    { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(key, expected);
}

// Used when a username doesn't exist, so a failed login takes the same time either way.
export const DUMMY_HASH = await hashPassword(crypto.randomBytes(16).toString('hex'));

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error('JWT_SECRET must be set to at least 32 characters');
  return s;
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const TTL_DAYS = Number(process.env.SESSION_DAYS || 60); // long so the app keeps working offline

export const SESSION_DAYS = TTL_DAYS;

/** A token for a user, naming the session (signed-in device) it belongs to. */
export function signToken(user, sessionId) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url(JSON.stringify({ sub: user.id, v: user.token_version, sid: sessionId, iat: now, exp: now + TTL_DAYS * 86400 }));
  const sig = crypto.createHmac('sha256', secret()).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

function verifyToken(token) {
  const [h, p, s] = String(token).split('.');
  if (!h || !p || !s) return null;
  const expected = crypto.createHmac('sha256', secret()).update(`${h}.${p}`).digest();
  const given = Buffer.from(s, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch {
    return null;
  }
}

/** "Chrome on Android", "Safari on iPhone": enough to tell devices apart in the list. */
export function deviceName(userAgent) {
  const ua = String(userAgent || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox'
    : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [browser, os].filter(Boolean).join(' on ') || 'Unknown device';
}

/** Record a sign-in as a new session and return a token for it. */
export async function startSession(user, req) {
  const { rows } = await query(
    'INSERT INTO sessions (user_id, token_version, device, ip) VALUES ($1,$2,$3,$4) RETURNING id',
    [user.id, user.token_version, deviceName(req.headers?.['user-agent']).slice(0, 100), String(req.ip || '').slice(0, 100)]);
  count('signins');
  active(user.id);
  return signToken(user, rows[0].id);
}

const SEEN_EVERY_MS = 5 * 60 * 1000;

export async function authenticate(req) {
  const header = req.headers.authorization || '';
  const payload = header.startsWith('Bearer ') ? verifyToken(header.slice(7)) : null;
  if (!payload) throw new HttpError(401, 'Please log in again');
  const { rows } = await query(
    `SELECT u.*, s.id AS session_id, s.revoked_at AS session_revoked, s.last_seen_at AS session_seen
     FROM users u LEFT JOIN sessions s ON s.id = $2 AND s.user_id = u.id WHERE u.id = $1`,
    [payload.sub, payload.sid && /^[0-9a-f-]{36}$/i.test(payload.sid) ? payload.sid : null]);
  const user = rows[0];
  if (!user || !user.is_active || user.token_version !== payload.v) throw new HttpError(401, 'Please log in again');
  // Tokens from before sessions were recorded have no sid and stay valid until the password changes
  // or "Sign out other devices" is used. A token whose session was signed out doesn't.
  if (payload.sid && (!user.session_id || user.session_revoked)) throw new HttpError(401, 'Please log in again');
  if (user.session_id && Date.now() - new Date(user.session_seen) > SEEN_EVERY_MS) {
    active(user.id);
    await query('UPDATE sessions SET last_seen_at=now(), ip=$2 WHERE id=$1', [user.session_id, String(req.ip || '').slice(0, 100)]);
  }
  return user;
}

export async function authenticateAdmin(req) {
  const user = await authenticate(req);
  if (!user.is_admin) throw new HttpError(403, 'Admins only');
  return user;
}

/** Someone who joined with Tavvi.app has no password here. */
export const hasPassword = (u) => String(u.password_hash).startsWith('scrypt$');
/** What password_hash holds for them: no password matches it. */
export const NO_PASSWORD = 'none';

/** Who sent something, for the Network Manager: their Tavvi.app id when they have one, so replies show in their Messages there. */
export const hubPerson = (u) => (u?.tavvi_sub ? { tavvi_sub: u.tavvi_sub } : {});

export function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    email: u.email || '',
    displayName: u.display_name,
    isAdmin: u.is_admin,
    isActive: u.is_active,
    vehicle: u.vehicle,
    mustChangePassword: !!u.must_change_password,
    twoFactor: !!u.totp_enabled,
    invitePending: !!u.invited_at,
    pendingApproval: !!u.pending_approval,
    hasPassword: hasPassword(u),
    tavviLinked: !!u.tavvi_sub,
    emailConfirmed: u.email_confirmed !== false,
    createdAt: u.created_at,
  };
}
