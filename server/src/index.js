import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrate, query, databaseFormat } from './db.js';
import { HttpError, readJson, readRaw, sendHtml, sendJson, sendRobots, serveStatic } from './http.js';
import { hashPassword } from './auth.js';
import { api, MAX_FILE_BYTES } from './api.js';
import { startJobs } from './jobs.js';
import { loadSettings, maintenanceOn, maintenanceMessage } from './settings.js';
import { writeUpdateConfig, startReady, noteUse } from './updates.js';
import { authenticate } from './auth.js';
import './admin.js';
import './visitors.js';
import { handleConnector } from './connector.js';
import { logError } from './errors.js';
import { handlePublic } from './support.js';
import { handleSignup } from './signup.js';
import { notFoundPage } from './pages.js';
import { handleHub } from './hub.js';
import { handleTavvi } from './tavvi.js';
import { chooseDatabase, netdb } from './networkdb.js';
import { captureConsole } from './serverlog.js';

captureConsole();

const CLIENT_DIR = path.resolve(process.env.CLIENT_DIR || 'public');
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const PKG_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
const APP_VERSION = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8')).version;

function clientIp(req) {
  if (TRUST_PROXY) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress || 'unknown';
}

// What still answers everyone in maintenance mode: signing in (which then lets only admins through) and its options.
const MAINTENANCE_OPEN = new Set(['/api/auth/login', '/api/auth/options', '/api/auth/logout', '/api/auth/tavvi', '/api/public/status']);

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (pathname === '/api/health') {
    const database = await databaseFormat();
    return sendJson(res, 200, { ok: true, version: APP_VERSION, database, ...(maintenanceOn() ? { maintenance: true } : {}) });
  }

  // The Network Manager and Tavvi.app reach the app in maintenance mode too (that's how it is switched off from there).
  if (pathname === '/api/hub' || pathname.startsWith('/api/hub/')) return handleHub(req, res, url, clientIp(req));
  if (await handleTavvi(req, res, url, clientIp(req))) return;

  // Maintenance mode: only admins use the server. The app keeps working on people's devices and syncs later.
  if (pathname.startsWith('/api/') && maintenanceOn() && !MAINTENANCE_OPEN.has(pathname)) {
    const user = await authenticate({ headers: req.headers, ip: clientIp(req) }).catch(() => null);
    if (!user?.is_admin) return sendJson(res, 503, { error: maintenanceMessage(), maintenance: true });
  }

  if (pathname.startsWith('/api/')) {
    const m = api.match(req.method, pathname);
    if (!m) throw new HttpError(404, 'Not found');
    if (m.methodNotAllowed) throw new HttpError(405, 'Method not allowed');
    const ctx = { method: req.method, headers: req.headers, params: m.params, ip: clientIp(req), url };
    if ((req.method === 'PUT' && pathname.startsWith('/api/files/')) || (req.method === 'POST' && pathname === '/api/receipts/read-ai')) {
      ctx.body = {};
      ctx.rawBody = await readRaw(req, MAX_FILE_BYTES);
    } else {
      ctx.body = await readJson(req);
    }
    const out = await m.handler(ctx, res);
    noteUse(req.method, pathname, ctx.body);
    if (res.headersSent) return;
    if (out && out.status && out.body) return sendJson(res, out.status, out.body);
    return sendJson(res, 200, out ?? { ok: true });
  }

  if (await handleConnector(req, res, url, clientIp(req))) return;

  if (await handlePublic(req, res, pathname, clientIp(req))) return;
  if (await handleSignup(req, res, url, clientIp(req))) return;

  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
  if (pathname === '/robots.txt') return sendRobots(res, req.method);
  // A friendly page with status 404 for any address the app doesn't have.
  if (!serveStatic(CLIENT_DIR, req, res, pathname)) return sendHtml(res, 404, req.method === 'HEAD' ? '' : notFoundPage());
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (res.headersSent) return res.destroy();
    // After refusing a large body, close the connection rather than reuse a half-read stream.
    if (err.status === 413) res.setHeader('Connection', 'close');
    if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
    console.error(err);
    logError('server', err, { method: req.method, path: String(req.url).split('?')[0], version: APP_VERSION });
    sendJson(res, 500, { error: 'Something went wrong on the server' });
  });
});

async function bootstrapAdmin() {
  const { rows } = await query('SELECT count(*)::int AS n FROM users');
  if (rows[0].n > 0) return;
  const username = (process.env.ADMIN_USERNAME || 'admin@example.com').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!password || password.length < 8) {
    console.warn('No users exist yet. Set ADMIN_PASSWORD (8+ characters) to create the first admin.');
    return;
  }
  // The first admin must choose their own password the first time they sign in.
  await query(
    'INSERT INTO users (username, display_name, password_hash, is_admin, must_change_password) VALUES ($1,$2,$3,true,true)',
    [username, process.env.ADMIN_NAME || 'Administrator', await hashPassword(password)]
  );
  console.log(`Created the first admin account "${username}". They will be asked to change the password on first sign-in.`);
}

async function main() {
  for (let i = 0; ; i++) {
    try { await chooseDatabase(); await migrate(); break; } catch (e) {
      if (i >= 30) throw e;
      console.log('Waiting for the database…');
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  await loadSettings();
  await writeUpdateConfig();
  await bootstrapAdmin();
  // The daily backup and tidy-ups (Settings, Scheduled jobs).
  await startJobs();
  // Whether it's a safe moment for the updater to install a new version by itself.
  startReady();
  // Fetches the network database's settings every hour, and at once when its password changes.
  netdb.watch();
  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => console.log(`Mileage Tracker v${APP_VERSION} listening on port ${port}`));
}

main().catch((e) => { console.error(e); process.exit(1); });
