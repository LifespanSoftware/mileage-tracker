// Sign in with Tavvi.app (TAVVI_INTEGRATION.md), through @lifespan/account-client, which does the OpenID Connect part. The
// app keeps its own users and its usual 60-day session, so working offline is unchanged. Site settings choose how people
// sign in: with a password here, either way, or with Tavvi.app only (create-admin on the server opens the recovery address /#local to an administrator for 24 hours).
import crypto from 'node:crypto';
import { createTavviClient, hasTwoStep, tavviLinks } from '@lifespan/account-client';
import { query } from './db.js';
import { HttpError, readRaw, sendHtml, sendJson } from './http.js';
import { api } from './api.js';
import { NO_PASSWORD, authenticate, authenticateAdmin, publicUser, startSession, verifyPassword } from './auth.js';
import { appKey, apiUrl, clientId, testApi, tavviApi, TavviApiError } from './tavviapi.js';
import { appUrl } from './mail.js';
import { audit } from './audit.js';
import { clearAttempts, limitAttempts } from './ratelimit.js';
import { logError } from './errors.js';
import { esc, shell } from './pages.js';
import { maintenanceMessage, maintenanceOn, selfSignupOpen, setting, signInMode, signupMode } from './settings.js';
import { askForApproval, sendWelcome } from './signup.js';

const TAVVI = { username: 'Tavvi.app' };
const HANDOFF_COOKIE = 'mt_tavvi';
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const adminTwoStep = () => setting('TAVVI_ADMIN_TWO_STEP') !== 'false';
const isAdminRole = (role) => /^(admin|administrator|owner)$/i.test(String(role || ''));

/** A sign-in refused for a reason the person should read. */
class Refusal extends Error {
  constructor(message, status = 403) { super(message); this.status = status; }
}

const bySub = async (sub) => (await query('SELECT * FROM users WHERE tavvi_sub=$1', [sub])).rows[0] || null;
const otherAdmins = async (id) => (await query('SELECT count(*)::int AS n FROM users WHERE is_admin AND is_active AND id <> $1', [id])).rows[0].n;

/** Whose email this is: a username that is the address, else the one account that has it saved. */
async function byEmail(email) {
  const { rows } = await query('SELECT * FROM users WHERE (username=$1 OR lower(email)=$1) AND email_confirmed AND invited_at IS NULL ORDER BY (username=$1) DESC', [email]);
  return rows[0]?.username === email || rows.length === 1 ? rows[0] : null;
}

/** The role in their grant at Tavvi.app. The only active administrator stays one, whatever Tavvi.app says. */
async function applyRole(sub, role) {
  const u = await bySub(sub);
  const admin = isAdminRole(role);
  if (!u || u.is_admin === admin) return;
  if (!admin && !(await otherAdmins(u.id))) {
    await audit(TAVVI, 'user.update', { target: u.username, detail: { kept: 'administrator: they are the only one' } });
    return;
  }
  await query('UPDATE users SET is_admin=$2, updated_at=now() WHERE id=$1', [u.id, admin]);
  await audit(TAVVI, 'user.update', { target: u.username, detail: { changes: [admin ? 'made administrator' : 'no longer administrator'] } });
}

async function endSessions(sub) {
  const u = await bySub(sub);
  if (!u) return;
  await query('UPDATE users SET token_version=token_version+1, updated_at=now() WHERE id=$1', [u.id]);
  await query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [u.id]);
  await audit(TAVVI, 'auth.sign_out_everywhere', { target: u.username });
}

async function applyProfile(u, claims) {
  const name = String(claims.name || '').trim().slice(0, 100);
  const email = claims.email_verified ? String(claims.email || '').trim().toLowerCase().slice(0, 200) : '';
  await query('UPDATE users SET display_name=COALESCE(NULLIF($2, \'\'), display_name), email=COALESCE(NULLIF($3, \'\'), email), tavvi_profile_version=$4, updated_at=now() WHERE id=$1',
    [u.id, name, email, claims.tavvi_profile_version ?? null]);
}

/** Change events from Tavvi.app, once each. Sessions have been ended already where they should be. */
async function onEvent({ type, sub, data }) {
  const u = await bySub(sub);
  if (!u) return;
  if (type === 'account.blocked' || type === 'access.removed') {
    if (!u.is_active || (u.is_admin && !(await otherAdmins(u.id)))) return;
    await query('UPDATE users SET is_active=false, tavvi_blocked=true, updated_at=now() WHERE id=$1', [u.id]);
    await audit(TAVVI, 'user.update', { target: u.username, detail: { changes: ['sign-in blocked'], why: type } });
  } else if (type === 'account.unblocked' || type === 'access.granted') {
    // Only a block that came from Tavvi.app: an administrator's own block here stays.
    const { rowCount } = await query('UPDATE users SET is_active=true, tavvi_blocked=false, updated_at=now() WHERE id=$1 AND tavvi_blocked', [u.id]);
    if (rowCount) await audit(TAVVI, 'user.update', { target: u.username, detail: { changes: ['sign-in allowed'], why: type } });
  } else if (type === 'account.deleted') {
    // Unlinked. Their account and journeys here stay for an administrator to keep or delete.
    await query('UPDATE users SET tavvi_sub=NULL, tavvi_profile_version=NULL WHERE id=$1', [u.id]);
    await audit(TAVVI, 'auth.tavvi_unlinked', { target: u.username });
  } else if (type === 'account.updated' || type === 'account.email_changed') {
    const version = Number(data?.version) || null;
    if (version && version <= Number(u.tavvi_profile_version || 0)) return;
    await applyProfile(u, { name: data?.name, email: data?.email, email_verified: true, tavvi_profile_version: version ?? u.tavvi_profile_version });
  }
}

/** Nobody here yet: make their account, if they were invited (here or at Tavvi.app) or sign-up is open. */
async function create(claims, { role }) {
  const email = String(claims.email).toLowerCase();
  // Invited here by email but not started: Tavvi.app has checked the address, just as the emailed link would.
  const { rows: [waiting] } = await query(
    'UPDATE users SET tavvi_sub=$2, invited_at=NULL, must_change_password=false, password_hash=$3, updated_at=now() WHERE username=$1 AND invited_at IS NOT NULL AND is_active RETURNING *', [email, claims.sub, NO_PASSWORD]);
  if (waiting) {
    await query('DELETE FROM password_resets WHERE user_id=$1', [waiting.id]);
    await audit(waiting, 'auth.invite_accepted', { target: email, detail: { with: 'Tavvi.app' } });
    sendWelcome(waiting).catch(() => {});
    return waiting;
  }
  const invited = !!role;
  if (!invited && !selfSignupOpen()) throw new Refusal("You haven't been invited to Mileage Tracker. Ask its administrator to invite you.");
  // A sign-up here with this address that was never confirmed can't be signed in to; the real owner takes its place.
  await query('DELETE FROM users WHERE username=$1 AND self_signup AND NOT email_confirmed', [email]);
  const pending = !invited && signupMode() === 'approval';
  const { rows } = await query(
    `INSERT INTO users (username, display_name, password_hash, is_admin, email, tavvi_sub, tavvi_profile_version, self_signup, pending_approval)
     VALUES ($1,$2,$3,$4,$1,$5,$6,$7,$8) ON CONFLICT (username) DO NOTHING RETURNING *`,
    [email, String(claims.name || '').trim().slice(0, 100) || email.split('@')[0], NO_PASSWORD, isAdminRole(role), claims.sub, claims.tavvi_profile_version ?? null, !invited, pending]);
  if (!rows[0]) throw new Refusal('That email address belongs to an account here that is not ready yet. Ask the administrator.');
  await audit(TAVVI, 'user.create', { target: email, detail: { admin: rows[0].is_admin, invited } });
  if (pending) await askForApproval(rows[0]);
  else sendWelcome(rows[0]).catch(() => {});
  return rows[0];
}

/** Hand the finished sign-in over: a one-time code in the address, that only this browser (its cookie) can use. */
async function handOff(user, { next }) {
  // Tavvi.app works again, so an open recovery address (create-admin) closes at once.
  await query('UPDATE users SET recovery_until=NULL WHERE id=$1 AND recovery_until IS NOT NULL', [user.id]);
  const code = crypto.randomBytes(32).toString('base64url');
  const secret = crypto.randomBytes(32).toString('base64url');
  const connector = next.startsWith('/oauth/authorize?');
  await query("INSERT INTO tavvi_handoffs (code_hash, user_id, purpose, expires_at) VALUES ($1,$2,$3, now() + interval '5 minutes')",
    [sha256(`${code}.${secret}`), user.id, connector ? 'connector' : 'app']);
  const to = connector ? `${next}&tavvi_code=${code}` : `/#tavvi?code=${code}`;
  const secure = appUrl().startsWith('https:') ? '; Secure' : '';
  return new Response(null, { status: 303, headers: { location: to, 'cache-control': 'no-store', 'set-cookie': `${HANDOFF_COOKIE}=${secret}; Path=/; HttpOnly; SameSite=Lax; Max-Age=300${secure}` } });
}

/** The user a handed-over code is for, or null. It works once. */
export async function takeHandoff(headers, code, purpose) {
  const secret = /(?:^|;\s*)mt_tavvi=([\w-]+)/.exec(headers.cookie || '')?.[1];
  if (!secret || !code) return null;
  const { rows } = await query(
    `DELETE FROM tavvi_handoffs h USING users u WHERE h.code_hash=$1 AND h.purpose=$2 AND h.expires_at > now() AND u.id = h.user_id AND u.is_active RETURNING u.*`,
    [sha256(`${code}.${secret}`), purpose]);
  return rows[0] || null;
}

function buildClient() {
  return createTavviClient({
    clientId: clientId(), clientSecret: appKey(), apiUrl: apiUrl(), baseUrl: appUrl(), kind: 'invite',
    hooks: {
      findBySub: bySub,
      findByEmail: byEmail,
      async link(u, claims) {
        if (u.tavvi_sub && u.tavvi_sub !== claims.sub) throw new Refusal('Your account here is already linked to a different Tavvi.app account. Ask your administrator.');
        await query('UPDATE users SET tavvi_sub=$2, must_change_password=false, updated_at=now() WHERE id=$1', [u.id, claims.sub]);
        await audit(u, 'auth.tavvi_linked', { target: u.username });
      },
      async checkPassword(u, password) {
        try { await limitAttempts(`tavvi-link:${u.id}`, { windowMs: 15 * 60000, limit: 10 }); } catch (e) { throw new Refusal(e.message, 429); }
        const ok = u.is_active && await verifyPassword(password, u.password_hash);
        if (ok) await clearAttempts(`tavvi-link:${u.id}`);
        return ok;
      },
      create,
      isBlocked: async (u) => !(await query('SELECT is_active FROM users WHERE id=$1', [u.id])).rows[0]?.is_active,
      async allow(stale, claims) {
        const { rows: [u] } = await query('SELECT * FROM users WHERE id=$1', [stale.id]);
        if (u.pending_approval) return 'An administrator has not approved your account yet. You will get an email when they do.';
        if (maintenanceOn() && !u.is_admin) return maintenanceMessage();
        if (hasTwoStep(claims.amr)) return null;
        if (u.is_admin && adminTwoStep()) return 'Administrators need two-step sign-in at Tavvi.app. Turn it on at tavvi.app (Your account, Security), then sign in again.';
        // Two-step here must not be skipped by coming in through Tavvi.app without it.
        if (u.totp_enabled) return 'You have two-step sign-in on here. Turn it on at tavvi.app too (Your account, Security), then sign in again.';
        return null;
      },
      profileVersion: (u) => (u.tavvi_profile_version === null ? null : Number(u.tavvi_profile_version)),
      applyProfile,
      idOf: (u) => u.id,
      roleOf: (u) => (u.is_admin ? 'admin' : null),
      createSession: handOff,
      applyRole,
      endSessions,
      async seenJti(jti, expiresAt) {
        const { rowCount } = await query('INSERT INTO tavvi_seen_tokens (jti, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT DO NOTHING', [String(jti).slice(0, 200), expiresAt / 1000]);
        return !rowCount;
      },
      onEvent,
      page: (title, html) => shell(title, html.replace(/^\s*<h1>.*?<\/h1>/s, '')),
    },
  });
}

let cached = { key: '', client: null };
/** The client for the settings as they are, or null until the site address and the app key are set. */
export function tavviClient() {
  if (!appKey() || !/^https?:\/\//.test(appUrl())) return null;
  const key = JSON.stringify([clientId(), appKey(), apiUrl(), appUrl()]);
  if (cached.key !== key) cached = { key, client: buildClient() };
  return cached.client;
}

/** node's request as a standard one, for the package. */
const standard = (req, url, body) => new Request(new URL(url.pathname + url.search, appUrl()), {
  method: req.method, headers: Object.entries(req.headers).filter(([, v]) => typeof v === 'string'), body: body?.length ? body : undefined,
});
const send = async (res, r) => {
  const html = (r.headers.get('content-type') || '').startsWith('text/html') ? await r.text() : null;
  if (r.headers.getSetCookie().length) res.setHeader('Set-Cookie', r.headers.getSetCookie());
  if (html !== null) return sendHtml(res, r.status, html);
  if (r.headers.get('location')) { res.writeHead(r.status, { Location: r.headers.get('location'), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); return res.end(); }
  const text = await r.text();
  if (text) return sendJson(res, r.status, JSON.parse(text));
  res.writeHead(r.status, { 'Cache-Control': 'no-store' });
  return res.end();
};
const refuse = (res, status, message) => sendHtml(res, status, shell("Couldn't sign you in", `<p class="bad">${esc(message)}</p><p><a href="/">Sign in</a></p>`));

/** Answers /auth/tavvi/* and /api/tavvi/events; false for anything else. */
export async function handleTavvi(req, res, url, ip) {
  const p = url.pathname;
  if (!p.startsWith('/auth/tavvi/') && p !== '/api/tavvi/events') return false;
  const signingIn = p !== '/api/tavvi/events' && p !== '/auth/tavvi/logout';
  const client = tavviClient();
  if (!client) { if (signingIn) refuse(res, 404, "Tavvi.app sign-in isn't set up here."); else sendJson(res, 404, { error: 'not_configured' }); return true; }
  // Signing out and blocking still work in local mode: they only ever take access away.
  if (signingIn && signInMode() === 'local') { refuse(res, 403, 'Signing in with Tavvi.app is switched off here. Use your password.'); return true; }
  try {
    if (signingIn) await limitAttempts(`tavvi:${ip}`, { windowMs: 15 * 60000, limit: 60 });
    const r = await client.handle(standard(req, url, req.method === 'POST' ? await readRaw(req, 100 * 1024) : null));
    if (r) await send(res, r);
    else sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    if (e instanceof Refusal || e instanceof HttpError) { if (signingIn) refuse(res, e.status, e.message); else sendJson(res, e.status, { error: e.message }); return true; }
    await logError('server', e, { method: req.method, path: p });
    if (signingIn) refuse(res, 502, "Tavvi.app couldn't be reached. Try again in a minute.");
    else sendJson(res, 500, { error: 'server_error' });
  }
  return true;
}

/** The app swaps its one-time code for its usual session. */
api.post('/api/auth/tavvi', async (req) => {
  await limitAttempts(`tavvi-code:${req.ip}`, { windowMs: 15 * 60000, limit: 30 });
  const user = await takeHandoff(req.headers, req.body.code, 'app');
  if (!user) throw new HttpError(400, 'That sign-in has run out. Try again.');
  await audit(user, 'auth.tavvi_sign_in', { target: user.username, ip: req.ip });
  return { token: await startSession(user, req), user: publicUser(user) };
});

/** The person's pages at Tavvi.app and the other apps they use, for Settings. The list is empty when Tavvi.app can't say. */
api.get('/api/me/tavvi', async (req) => {
  const me = await authenticate(req);
  if (!me.tavvi_sub || !appKey()) return { linked: false, canLink: signInMode() !== 'local' };
  const links = tavviLinks(process.env.TAVVI_ISSUER || undefined);
  const answer = await tavviApi(`/account/accounts/${encodeURIComponent(me.tavvi_sub)}/apps`, { timeoutMs: 4000 }).catch(() => null);
  const list = Array.isArray(answer) ? answer : answer?.apps || answer?.items || [];
  const apps = list.map((a) => ({ name: String(a?.name || '').slice(0, 60), url: String(a?.url || a?.address || '') })).filter((a) => a.name && /^https:\/\//.test(a.url));
  return { linked: true, links, apps };
});

/**
 * After someone linked saves their name here, it goes to their Tavvi.app account too. Never fails the save: returns
 * { sent, apps } with the apps it changes in, or { sent: false } when Tavvi.app can't take it.
 */
export async function sendProfile(user) {
  if (!user.tavvi_sub || !appKey() || !user.display_name) return { sent: false };
  try {
    const r = await tavviApi(`/account/accounts/${encodeURIComponent(user.tavvi_sub)}/profile`, { method: 'PATCH', body: { name: user.display_name }, timeoutMs: 5000 });
    if (Number.isFinite(r?.version)) await query('UPDATE users SET tavvi_profile_version=GREATEST(COALESCE(tavvi_profile_version, 0), $2) WHERE id=$1', [user.id, r.version]);
    return { sent: true, apps: (Array.isArray(r?.apps) ? r.apps : []).map((a) => String(a?.name || '')).filter(Boolean) };
  } catch (e) {
    // 404 and 501: Tavvi.app doesn't take profile changes from apps yet.
    if (!(e instanceof TavviApiError && [404, 501, 503].includes(e.status))) await logError('server', e, { path: 'profile to Tavvi.app' });
    return { sent: false };
  }
}

/** Site settings, Tavvi.app, Test: the app key, then the sign-in client, and the addresses to give the Network Manager. */
api.post('/api/admin/settings/test-tavvi', async (req) => {
  const me = await authenticateAdmin(req);
  await audit(me, 'settings.test_tavvi', { ip: req.ip });
  if (!appKey()) throw new HttpError(400, 'Save the app key first');
  const r = await testApi();
  if (!r.ok) throw new HttpError(400, r.error);
  const client = tavviClient();
  const signIn = client ? await client.test().catch((e) => ({ ok: false, message: e.message })) : { ok: false, message: 'Set the site address first: people come back to it after signing in.' };
  const base = appUrl();
  return { ...r, signIn, addresses: base ? { callback: `${base}/auth/tavvi/callback`, logout: `${base}/auth/tavvi/logout`, events: `${base}/api/tavvi/events` } : null };
});
