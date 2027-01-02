// Runs the server tests. The end-to-end suites each get a fresh database and their own server.
//   TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/postgres npm test
// pg_dump and pg_restore must be on the PATH (the backup test uses them).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, withServer } from './harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const admin = { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'adminpass123' };
// An app key, for the tests that do admin work as the Network Manager (network-manager.mjs). Nothing answers at the address.
const network = { TAVVI_API_URL: 'http://127.0.0.1:9', TAVVI_APP_KEY: 'tk_mileage_test' };
// A stand-in for the folder the updater shares with the app, with what the updater would have written.
function updateDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mileage-updates-'));
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({
    state: 'idle', updatedAt: new Date().toISOString(), current: { version: '1.0.0', sha: 'aaa' },
    latest: { version: '9.9.9', sha: 'bbb', checkedAt: new Date().toISOString(), error: '' }, available: true,
    lastUpdate: { at: '', ok: false, from: '', to: '', message: '', by: '' }, mode: 'auto', time: '03:30', branch: 'main', token: true,
    versions: [
      { tag: 'keep-aaa', version: '1.0.0', sha: 'aaa', installedAt: new Date().toISOString(), current: true },
      { tag: 'keep-v0.9.0', version: '0.9.0', sha: '', installedAt: '', current: false },
    ],
    held: false, progress: null,
  }));
  return dir;
}
// The app's own index.html and public files, as the server sends them, for the search engine checks.
function clientDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mileage-client-'));
  const client = path.join(here, '..', '..', 'client');
  fs.copyFileSync(path.join(client, 'index.html'), path.join(dir, 'index.html'));
  for (const f of fs.readdirSync(path.join(client, 'public'))) fs.copyFileSync(path.join(client, 'public', f), path.join(dir, f));
  return dir;
}
const SUITES = [
  { file: 'api.test.mjs', db: 'mileage_test_api', port: 3181, env: admin },
  { file: 'visitors.test.mjs', db: 'mileage_test_visitors', port: 3189, env: admin },
  { file: 'fuel.test.mjs', db: 'mileage_test_fuel', port: 3182, env: { ADMIN_PASSWORD: 'first-admin-pass' } },
  { file: 'vehicles.test.mjs', db: 'mileage_test_vehicles', port: 3183, env: admin },
  { file: 'connector.test.mjs', db: 'mileage_test_connector', port: 3185, env: { ...admin, ...network, UPDATE_DIR: updateDir() } },
  { file: 'admin.test.mjs', db: 'mileage_test_admin', port: 3186, env: { ...admin, ...network, INSTALL_KIND: 'docker', UPDATE_CHECK_URL: 'http://127.0.0.1:3296/package.json' } },
  { file: 'knowledgebank.test.mjs', db: 'mileage_test_kb', port: 3188, env: { ...admin, KB_PORT: '3295', TAVVI_API_URL: 'http://127.0.0.1:3295', TAVVI_APP_KEY: 'kb_mileage_test' } },
  { file: 'settings.test.mjs', db: 'mileage_test_settings', port: 3187, env: { ...admin, ...network, SINK_PORT: '3197', UPDATE_DIR: updateDir() } },
  { file: 'support.test.mjs', db: 'mileage_test_support', port: 3190, env: { ...admin, TAVVI_API_URL: 'http://127.0.0.1:9' } },
  {
    file: 'signup.test.mjs', db: 'mileage_test_signup', port: 3191,
    env: { ...admin, TRUST_PROXY: 'true', APP_URL: 'http://127.0.0.1:3191', SMTP_HOST: '127.0.0.1', SMTP_PORT: '3198', SMTP_FROM: 'Mileage <mileage@example.com>' }, clientDir: clientDir(),
  },
  {
    file: 'tavvi.test.mjs', db: 'mileage_test_tavvi', port: 3192,
    env: {
      ...admin, UPDATE_DIR: updateDir(), APP_URL: 'http://127.0.0.1:3192', TAVVI_PORT: '3293', TAVVI_ISSUER: 'http://127.0.0.1:3293', TAVVI_API_URL: 'http://127.0.0.1:3293/v1', TAVVI_APP_KEY: 'tk_mileage_test',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: '3199', SMTP_FROM: 'Mileage <mileage@example.com>', SIGN_IN_MODE: 'both',
    }, clientDir: clientDir(),
  },
  { file: 'networkdb.test.mjs', db: 'mileage_test_netdb', port: 3193, env: { ...admin, TAVVI_PORT: '3294', TAVVI_API_URL: 'http://127.0.0.1:3294', TAVVI_APP_KEY: 'tk_netdb_test' } },
  { file: 'plans.test.mjs', db: 'mileage_test_plans', port: 3200, env: { ...admin, ...network } },
  { file: 'feature-checks.test.mjs', db: 'mileage_test_checks', port: 3201, env: { ...admin, ...network } },
  { file: 'search.test.mjs', db: 'mileage_test_search', port: 3189, env: {}, clientDir: clientDir() },
  {
    file: 'security.test.mjs', db: 'mileage_test_security', port: 3184,
    env: { ADMIN_PASSWORD: 'first-admin-pass', APP_URL: 'http://127.0.0.1:3184', SMTP_HOST: '127.0.0.1', SMTP_PORT: '3194', TRUST_PROXY: 'true' },
  },
];

let failed = process.env.ONLY ? 0 : await run(process.execPath, [path.join(here, 'report-upload.test.mjs')]);
failed += await run(process.execPath, [path.join(here, 'totp.test.mjs')]);
failed += await run(process.execPath, [path.join(here, 'pages.test.mjs')]);
failed += await run(process.execPath, [path.join(here, 'webauthn.test.mjs')]);
failed += await run(process.execPath, [path.join(here, 'emails.test.mjs')]);
failed += await run(process.execPath, [path.join(here, 'updater.test.mjs')]);
for (const suite of SUITES.filter((x) => !process.env.ONLY || process.env.ONLY.split(',').includes(x.file))) {
  console.log(`\n── ${suite.file} ──`);
  try {
    // The suite's own database, for tests that look at what is stored.
    const dbUrl = new URL(process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/postgres');
    dbUrl.pathname = `/${suite.db}`;
    failed += await withServer(suite, (base) => run(process.execPath, [path.join(here, suite.file)], { BASE: base, DATABASE_URL: dbUrl.href, ...suite.env }));
  } catch (e) {
    console.error(e.message);
    failed += 1;
  }
}

console.log(failed ? '\nServer tests FAILED' : '\nAll server tests passed');
process.exit(failed ? 1 : 0);
