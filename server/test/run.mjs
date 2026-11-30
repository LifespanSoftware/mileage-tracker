// Runs the server tests. The end-to-end suites each get a fresh database and their own server.
//   TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/postgres npm test
// pg_dump and pg_restore must be on the PATH (the backup test uses them).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, withServer } from './harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const admin = { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'adminpass123' };
const SUITES = [
  { file: 'api.test.mjs', db: 'mileage_test_api', port: 3181, env: admin },
  { file: 'fuel.test.mjs', db: 'mileage_test_fuel', port: 3182, env: { ADMIN_PASSWORD: 'first-admin-pass' } },
  { file: 'vehicles.test.mjs', db: 'mileage_test_vehicles', port: 3183, env: admin },
  { file: 'connector.test.mjs', db: 'mileage_test_connector', port: 3185, env: admin },
  { file: 'admin.test.mjs', db: 'mileage_test_admin', port: 3186, env: admin },
  { file: 'settings.test.mjs', db: 'mileage_test_settings', port: 3187, env: { ...admin, SINK_PORT: '3197' } },
  {
    file: 'security.test.mjs', db: 'mileage_test_security', port: 3184,
    env: { ADMIN_PASSWORD: 'first-admin-pass', APP_URL: 'http://127.0.0.1:3184', SMTP_HOST: '127.0.0.1', SMTP_PORT: '3194' },
  },
];

let failed = await run(process.execPath, [path.join(here, 'report-upload.test.mjs')]);
failed += await run(process.execPath, [path.join(here, 'totp.test.mjs')]);
for (const suite of SUITES) {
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
