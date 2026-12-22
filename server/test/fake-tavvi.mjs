// A stand-in for Tavvi.app and its API (TAVVI_API.md, TAVVI_INTEGRATION.md), for tests: discovery, keys, the sign-in and
// token addresses, /v1 with the app key, and signed calls to the app's /api/hub. Nothing leaves the machine.
import http from 'node:http';
import crypto from 'node:crypto';

const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const nowS = () => Math.floor(Date.now() / 1000);

export async function fakeTavvi({ port, key, clientId = 'mileage', app }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const url = `http://127.0.0.1:${port}`;
  const t = { url, person: null, codes: new Map(), events: [], batches: 0, seen: [], down: false, pictures: false, media: 0, dropIds: false, database: null, backups: [] };
  const jwt = (payload, typ = 'JWT') => {
    const head = `${b64u({ alg: 'RS256', kid: 'k1', typ })}.${b64u(payload)}`;
    return `${head}.${crypto.sign('sha256', Buffer.from(head), privateKey).toString('base64url')}`;
  };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, url);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const json = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    const bearer = req.headers.authorization === `Bearer ${key}`;
    if (u.pathname === '/.well-known/openid-configuration') {
      return json(200, { issuer: url, authorization_endpoint: `${url}/authorize`, token_endpoint: `${url}/token`, jwks_uri: `${url}/jwks` });
    }
    if (u.pathname === '/jwks') return json(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
    if (u.pathname === '/authorize') {
      const code = crypto.randomBytes(12).toString('hex');
      t.codes.set(code, { person: t.person, nonce: u.searchParams.get('nonce'), challenge: u.searchParams.get('code_challenge') });
      const back = new URL(u.searchParams.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', u.searchParams.get('state'));
      res.writeHead(302, { location: back.href });
      return res.end();
    }
    if (u.pathname === '/token') {
      const [id, secret] = Buffer.from(String(req.headers.authorization).slice(6), 'base64').toString().split(':').map(decodeURIComponent);
      if (id !== clientId || secret !== key) return json(401, { error: 'invalid_client' });
      const f = new URLSearchParams(raw);
      const c = t.codes.get(f.get('code'));
      t.codes.delete(f.get('code'));
      if (!c || crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== c.challenge) return json(400, { error: 'invalid_grant' });
      const p = c.person;
      return json(200, { token_type: 'Bearer', access_token: 'x', id_token: jwt({
        iss: url, aud: clientId, iat: nowS(), exp: nowS() + 300, nonce: c.nonce, sub: p.sub, email: p.email, email_verified: p.verified ?? true, name: p.name,
        amr: p.amr || ['pwd'], ...(p.role ? { tavvi_role: p.role } : {}), ...(p.version ? { tavvi_profile_version: p.version } : {}),
      }) });
    }
    t.seen.push({ method: req.method, path: u.pathname, authorization: req.headers.authorization, body: (() => { try { return JSON.parse(raw); } catch { return raw; } })() });
    if (t.down) return json(503, { error: 'The bank is stopped.' });
    if (u.pathname.startsWith('/v1') && !bearer) return json(401, { error: 'Unknown app key.' });
    if (u.pathname === '/v1') return json(200, { app: clientId, name: 'Mileage Tracker', features: { signin: true, ai: true, memory: true, hub: true, pictures: t.pictures } });
    if (u.pathname === '/v1/database') return t.database ? json(200, t.database) : json(403, { error: 'Network database is off for this app (Network Manager, Apps).' });
    if (u.pathname === '/v1/database/backup' && req.method === 'POST') {
      t.backups.push(JSON.parse(raw).reason);
      return json(200, { ok: true, file: `mileage-${t.backups.length}.dump.enc`, size: 4096 });
    }
    if (u.pathname === '/v1/hub/events') {
      const { events } = JSON.parse(raw);
      t.batches++;
      for (const e of events) if (!t.events.some((x) => x.id === e.id)) t.events.push(e);
      return json(202, { received: t.dropIds ? [] : events.map((e) => e.id) });
    }
    if (u.pathname === '/v1/media' && req.method === 'POST') {
      if (!t.pictures) return json(403, { error: 'Pictures is not switched on for this app.' });
      t.media++;
      return json(201, { url: `https://cdn.tavvi.app/mileage/${/name="name"\r\n\r\n([^\r]+)/.exec(raw)[1]}-abcd1234.png` });
    }
    if (u.pathname === '/v1/altcha/verify') return json(200, { ok: JSON.parse(raw).payload === 'good', reason: null });
    if (u.pathname === '/v1/memory/feedback' || u.pathname === '/v1/memory/remember') return json(201, { ok: true });
    if (/\/v1\/account\/accounts\/[^/]+\/apps$/.test(u.pathname)) return json(200, { apps: [{ name: 'LoopyKin', url: 'https://loopykin.example' }, { name: 'Bad', url: 'javascript:alert(1)' }] });
    if (/\/v1\/account\/accounts\/[^/]+\/profile$/.test(u.pathname)) return json(200, { version: 9, apps: [{ name: 'LoopyKin' }] });
    return json(404, { error: 'No such address' });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));

  t.sign = (method, path, body = '', { k = key, at = nowS() } = {}) => `t=${at},v1=${crypto.createHmac('sha256', k).update(`${at}.${method}.${path}.${body}`).digest('hex')}`;
  /** A call to the app's /api/hub, as the Network Manager makes it. `actor: null` leaves out who asked. */
  t.hub = async (method, path, payload, { actor = { sub: 'owner', name: 'Owner' }, signature, version = '1', ...how } = {}) => {
    const full = `/api/hub${path}`;
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const headers = { 'x-hub-version': version, 'x-tavvi-signature': signature ?? t.sign(method, full, body, how) };
    if (body) headers['content-type'] = 'application/json';
    if (actor) headers['x-hub-actor'] = JSON.stringify(actor);
    const r = await fetch(app + full, { method, headers, body: body || undefined });
    return { s: r.status, j: await r.json(), version: r.headers.get('x-hub-version') };
  };
  /** A signed change event, or a back-channel logout. */
  t.event = (sub, type, data = {}, jti = crypto.randomUUID()) => fetch(`${app}/api/tavvi/events`, {
    method: 'POST', headers: { 'content-type': 'application/secevent+jwt' },
    body: jwt({ iss: url, aud: clientId, iat: nowS(), jti, sub, events: { [type]: data } }, 'secevent+jwt'),
  });
  t.logout = (sub) => fetch(`${app}/auth/tavvi/logout`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ logout_token: jwt({ iss: url, aud: clientId, iat: nowS(), exp: nowS() + 120, jti: crypto.randomUUID(), sub, events: { 'http://schemas.openid.net/event/backchannel-logout': {} } }, 'logout+jwt') }),
  });
  t.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return t;
}
