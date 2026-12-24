// Browser test of the built app against a real server and a fresh database.
//   (cd client && npm install && npm run build) && (cd server && npm install)
//   cd e2e && npm install && npx playwright install chromium
//   TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/postgres npm test
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, withServer } from '../server/test/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.join(here, '..', 'client', 'dist');
if (!fs.existsSync(path.join(clientDir, 'index.html'))) {
  console.error('Build the client first: cd client && npm install && npm run build');
  process.exit(1);
}

// A stand-in api.tavvi.app: it says Claude is available, and Claude reads the test receipt.
const bank = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.headers['x-api-key'] !== 'kb_e2e' && req.headers.authorization !== 'Bearer kb_e2e') { res.statusCode = 401; res.end('{}'); return; }
  if (req.url === '/v1') { res.end(JSON.stringify({ app: 'mileage', name: 'Mileage Tracker', features: { ai: true } })); return; }
  if (req.url === '/v1/ai/anthropic/v1/messages') {
    const text = JSON.stringify({ date: '', amount: '59.19', litres: '42.31', pricePerLitre: '139.9', retailer: 'TESCO EXTRA' });
    res.end(JSON.stringify({ id: 'msg_e2e', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } }));
    return;
  }
  res.end('{"ok":true}');   // memory, and the check that a person is there (/v1/altcha/verify)
}).listen(3297, '127.0.0.1');

const env = {
  TAVVI_API_URL: 'http://127.0.0.1:3297', TAVVI_APP_KEY: 'kb_e2e',
  ADMIN_PASSWORD: 'first-admin-pass',
  // Password reset emails go to a mail server the test runs itself.
  APP_URL: 'http://127.0.0.1:3190', SMTP_HOST: '127.0.0.1', SMTP_PORT: '3195',
  // A stand-in for the folder the updater on a Proxmox container shares with the app.
  UPDATE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'mileage-updates-')),
};
fs.writeFileSync(path.join(env.UPDATE_DIR, 'status.json'), JSON.stringify({
  state: 'idle', updatedAt: new Date().toISOString(), current: { version: '0.0.0', sha: '' },
  latest: { version: '9.9.9', sha: 'abc', checkedAt: new Date().toISOString(), error: '' }, available: true,
  lastUpdate: { at: '', ok: false, message: '' }, mode: 'auto', time: '03:30', branch: 'main', token: true,
  versions: [
    { tag: 'keep-abc', version: '1.0.0', sha: 'abc', installedAt: new Date().toISOString(), current: true },
    { tag: 'keep-v0.9.0', version: '0.9.0', sha: '', installedAt: '', current: false },
  ],
  held: false, progress: null,
  window: { from: '03:30', until: '05:30' }, ci: { sha: 'abc', state: 'passed', detail: "GitHub's checks passed." },
  autoWait: { at: new Date().toISOString(), version: '9.9.9', reasons: ['Database backup is running.'] },
}));
let code = 0;
if (!process.env.ONLY || process.env.ONLY === 'app') {
  code ||= await withServer({ db: 'mileage_test_e2e', port: 3190, env, clientDir }, (base) =>
    run(process.execPath, [path.join(here, 'app.test.mjs')], { BASE: base, ...env }));
}
// Tavvi.app sign-in and the accessibility checks, on a server of their own.
if (!process.env.ONLY || process.env.ONLY === 'network') {
  const dbUrl = new URL(process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/postgres');
  dbUrl.pathname = '/mileage_test_e2e_network';
  const net = { ADMIN_PASSWORD: 'first-admin-pass', APP_URL: 'http://127.0.0.1:3201', TAVVI_PORT: '3298', TAVVI_ISSUER: 'http://127.0.0.1:3298', TAVVI_API_URL: 'http://127.0.0.1:3298', TAVVI_APP_KEY: 'tk_e2e', SIGN_IN_MODE: 'both' };
  code ||= await withServer({ db: 'mileage_test_e2e_network', port: 3201, env: net, clientDir }, (base) =>
    run(process.execPath, [path.join(here, 'network.test.mjs')], { BASE: base, DATABASE_URL: dbUrl.href, ...net }));
}
// A speed check of the main pages, and that a real page load is counted.
if (!process.env.ONLY || process.env.ONLY === 'speed') {
  const speed = { ADMIN_PASSWORD: 'first-admin-pass', APP_URL: 'http://127.0.0.1:3202' };
  code ||= await withServer({ db: 'mileage_test_e2e_speed', port: 3202, env: speed, clientDir }, (base) =>
    run(process.execPath, [path.join(here, 'speed.test.mjs')], { BASE: base, ...speed }));
}
bank.close();
process.exit(code);
