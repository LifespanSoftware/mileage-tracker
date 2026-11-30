// Tests for Site settings (stored encrypted, test email and S3), maintenance mode and signed-in devices.
// Start the server on an EMPTY database with ADMIN_USERNAME=admin, ADMIN_PASSWORD=adminpass123 and no SMTP_HOST, then:
//   BASE=http://localhost:3000 SINK_PORT=3197 DATABASE_URL=<same database> node server/test/settings.test.mjs
import pg from 'pg';
import { startSmtpSink } from './smtp-sink.mjs';

const B = process.env.BASE || 'http://localhost:3000';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
async function call(method, p, body, token, ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36') {
  const headers = { 'user-agent': ua };
  if (token) headers.authorization = 'Bearer ' + token;
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(B + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
}
const login = async (username, password, ua) => (await call('POST', '/api/auth/login', { username, password }, null, ua)).j.token;
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const mail = await startSmtpSink(Number(process.env.SINK_PORT));

const admin = await login('admin', 'adminpass123');
await call('POST', '/api/users', { username: 'fred', password: 'fredpass1' }, admin);
const fred = await login('fred', 'fredpass1');
const field = (r, name) => r.j.fields.find((f) => f.name === name);

// ── Site settings ──
ok((await call('GET', '/api/admin/settings', null, fred)).s === 403 && (await call('PUT', '/api/admin/settings', { values: {} }, fred)).s === 403, 'site settings are for admins only');
let r = await call('GET', '/api/admin/settings', null, admin);
ok(r.s === 200 && field(r, 'SMTP_HOST').source === null && r.j.email.configured === false && r.j.encryptionKey === 'JWT_SECRET', 'nothing set to start with');
ok((await call('GET', '/api/auth/options')).j.passwordReset === false, 'so "Forgot your password?" is off');

r = await call('PUT', '/api/admin/settings', { values: { SMTP_PORT: 'lots', APP_URL: 'mileage.example.com', BACKUP_TARGET: 'cloud', NOPE: 'x' } }, admin);
ok(r.s === 400 && /SMTP_PORT/.test(r.j.error) && /APP_URL/.test(r.j.error) && /BACKUP_TARGET/.test(r.j.error) && /NOPE/.test(r.j.error), 'bad values are refused, each named');

r = await call('PUT', '/api/admin/settings', { values: {
  APP_URL: 'https://mileage.example.com', SMTP_HOST: '127.0.0.1', SMTP_PORT: process.env.SINK_PORT, SMTP_SECURE: 'false',
  SMTP_USER: '', SMTP_PASS: 'very-secret-password', SMTP_FROM: 'Mileage <mileage@example.com>',
} }, admin);
ok(r.s === 200 && r.j.changed.includes('SMTP_PASS') && r.j.changed.includes('APP_URL'), 'settings saved');
ok(field(r, 'SMTP_PASS').set && field(r, 'SMTP_PASS').source === 'app' && field(r, 'SMTP_PASS').value === '' && !JSON.stringify(r.j).includes('very-secret-password'), 'the password is never sent back');
const { rows: [stored] } = await db.query("SELECT value, secret FROM site_settings WHERE key='SMTP_PASS'");
ok(stored.secret && stored.value.startsWith('v1:') && !stored.value.includes('very-secret'), 'and is stored encrypted');
const { rows: [host] } = await db.query("SELECT value FROM site_settings WHERE key='SMTP_HOST'");
ok(host.value === '127.0.0.1', 'other settings are stored as they are');
ok((await call('GET', '/api/auth/options')).j.passwordReset === true, '"Forgot your password?" comes on without a restart');

r = await call('POST', '/api/admin/settings/test-email', { to: 'not an address' }, admin);
ok(r.s === 400, 'test email needs an address');
const waiting = mail.next();
r = await call('POST', '/api/admin/settings/test-email', { to: 'boss@example.com' }, admin);
const msg = await waiting;
ok(r.s === 200 && msg.to.includes('boss@example.com') && /Email works/.test(msg.text) && /mileage@example.com/.test(msg.raw), 'the test email is sent with the saved settings');
await call('PUT', '/api/admin/settings', { values: { SMTP_PORT: '1' } }, admin);
r = await call('POST', '/api/admin/settings/test-email', { to: 'boss@example.com' }, admin);
ok(r.s === 400 && /didn't accept it/.test(r.j.error), 'a mail server that can\'t be reached is reported');
await call('PUT', '/api/admin/settings', { values: { SMTP_PORT: process.env.SINK_PORT } }, admin);

r = await call('PUT', '/api/admin/settings', { values: { SMTP_PASS: 'second-password' } }, admin);
ok(r.j.changed.includes('SMTP_PASS'), 'a secret can be replaced');
r = await call('PUT', '/api/admin/settings', { values: { SMTP_HOST: null } }, admin);
ok(field(r, 'SMTP_HOST').source === null && field(r, 'SMTP_PASS').source === 'app', 'clearing one leaves the others');
ok((await call('GET', '/api/auth/options')).j.passwordReset === false, 'and email is off again');
const activity = (await call('GET', '/api/audit', null, admin)).j.entries;
const changes = activity.filter((e) => e.action === 'settings.change');
ok(changes.length >= 3 && changes.some((e) => e.target.includes('SMTP_PASS')) && !JSON.stringify(activity).includes('password'.repeat(0) + 'second-password'), 'changes are in the activity log by name, without values');
ok(activity.some((e) => e.action === 'settings.test_email'), 'test emails are in the activity log');

r = await call('POST', '/api/admin/settings/test-s3', null, admin);
ok(r.s === 400 && /bucket/.test(r.j.error), 'S3 test without a bucket');
await call('PUT', '/api/admin/settings', { values: { S3_BUCKET: 'mileage-test', S3_ENDPOINT: 'http://127.0.0.1:1', S3_FORCE_PATH_STYLE: 'true', AWS_ACCESS_KEY_ID: 'AKIATEST', AWS_SECRET_ACCESS_KEY: 'shh' } }, admin);
r = await call('POST', '/api/admin/settings/test-s3', null, admin);
ok(r.s === 400 && /S3 didn't work/.test(r.j.error), 'an S3 that can\'t be reached is reported');
r = await call('GET', '/api/backups', null, admin);
ok(r.j.config.s3 === true, 'backups see the bucket set in the app');
await call('PUT', '/api/admin/settings', { values: { S3_BUCKET: null, S3_ENDPOINT: null, S3_FORCE_PATH_STYLE: null, AWS_ACCESS_KEY_ID: null, AWS_SECRET_ACCESS_KEY: null } }, admin);
ok((await call('GET', '/api/backups', null, admin)).j.config.s3 === false, 'and stop when it is cleared');

await call('PUT', '/api/admin/settings', { values: { BACKUP_TIME: '03:30' } }, admin);
let jobs = (await call('GET', '/api/admin/jobs', null, admin)).j.jobs;
ok(jobs.find((j) => j.id === 'backup').schedule === 'daily at 03:30' && jobs.find((j) => j.id === 'backup').nextRunAt, 'a backup time set in the app schedules the backup straight away');
await call('PUT', '/api/admin/settings', { values: { BACKUP_TIME: null } }, admin);
jobs = (await call('GET', '/api/admin/jobs', null, admin)).j.jobs;
ok(jobs.find((j) => j.id === 'backup').nextRunAt === null, 'and clearing it goes back to the environment (off here)');

// ── Maintenance mode ──
await call('PUT', '/api/admin/settings', { values: { MAINTENANCE_MODE: 'true', MAINTENANCE_MESSAGE: 'Moving to a new server, back by 6pm.' } }, admin);
r = await call('POST', '/api/sync', { cursor: 0 }, fred);
ok(r.s === 503 && r.j.maintenance === true && r.j.error === 'Moving to a new server, back by 6pm.', 'people get the maintenance message');
ok((await call('GET', '/api/auth/me', null, fred)).s === 503, 'on every API call');
r = await call('POST', '/api/auth/login', { username: 'fred', password: 'fredpass1' });
ok(r.s === 503 && r.j.maintenance, 'and cannot sign in');
ok((await call('POST', '/api/auth/login', { username: 'fred', password: 'wrong-pass' })).s === 401, 'a wrong password is still just wrong');
ok((await call('GET', '/api/auth/options')).j.maintenance === 'Moving to a new server, back by 6pm.', 'the sign-in screen gets the message');
ok((await call('GET', '/api/auth/me', null, admin)).s === 200 && (await login('admin', 'adminpass123')), 'admins still get in');
const health = await call('GET', '/api/health');
ok(health.s === 200 && health.j.maintenance === true, 'the health check still answers, saying so');
ok((await call('GET', '/api/admin/attention', null, admin)).j.items.some((i) => i.title === 'Maintenance mode is on'), 'and it needs attention');
await call('PUT', '/api/admin/settings', { values: { MAINTENANCE_MODE: 'false' } }, admin);
ok((await call('GET', '/api/auth/me', null, fred)).s === 200, 'off again: everyone is back');
const acts = (await call('GET', '/api/audit', null, admin)).j.entries.map((e) => e.action);
ok(acts.includes('maintenance.on') && acts.includes('maintenance.off'), 'turning it on and off is in the activity log');

// ── Signed-in devices ──
const phone = await login('fred', 'fredpass1', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1');
const laptop = await login('fred', 'fredpass1', 'Mozilla/5.0 (X11; Linux x86_64) Firefox/121.0');
r = await call('GET', '/api/auth/sessions', null, phone);
const devices = r.j.sessions.map((s) => s.device);
ok(r.s === 200 && r.j.sessions.length === 3 && devices.includes('Safari on iPhone') && devices.includes('Firefox on Linux') && devices.includes('Chrome on Windows'), 'each sign-in is listed with its device');
ok(r.j.sessions.filter((s) => s.current).length === 1 && r.j.sessions.find((s) => s.current).device === 'Safari on iPhone', 'this device is marked');
const laptopId = r.j.sessions.find((s) => s.device === 'Firefox on Linux').id;
ok((await call('DELETE', `/api/auth/sessions/${laptopId}`, null, admin)).s === 404, "nobody else's devices");
ok((await call('DELETE', `/api/auth/sessions/${r.j.sessions.find((s) => s.current).id}`, null, phone)).s === 400, 'this device signs out with Sign out');
ok((await call('DELETE', `/api/auth/sessions/${laptopId}`, null, phone)).s === 200, 'sign out one device');
ok((await call('GET', '/api/auth/me', null, laptop)).s === 401 && (await call('GET', '/api/auth/me', null, phone)).s === 200, 'that device is signed out, the others are not');
ok((await call('GET', '/api/auth/sessions', null, phone)).j.sessions.length === 2, 'and leaves the list');

r = await call('POST', '/api/auth/sessions/sign-out-others', null, phone);
ok(r.s === 200 && r.j.token && (await call('GET', '/api/auth/me', null, fred)).s === 401, 'sign out other devices');
const phone2 = r.j.token;
ok((await call('GET', '/api/auth/me', null, phone2)).s === 200 && (await call('GET', '/api/auth/me', null, phone)).s === 401, 'this device carries on with a new token');
r = await call('GET', '/api/auth/sessions', null, phone2);
ok(r.j.sessions.length === 1 && r.j.sessions[0].current && r.j.sessions[0].device === 'Safari on iPhone', 'only this device is left');

r = await call('POST', '/api/auth/password', { currentPassword: 'fredpass1', newPassword: 'fredpass2' }, phone2);
ok(r.s === 200 && (await call('GET', '/api/auth/sessions', null, r.j.token)).j.sessions[0]?.current, 'changing the password keeps this device in the list');
const afterPw = r.j.token;
ok((await call('POST', '/api/auth/logout', null, afterPw)).s === 200 && (await call('GET', '/api/auth/me', null, afterPw)).s === 401, 'Sign out ends the session on the server');
ok((await call('GET', '/api/audit', null, admin)).j.entries.some((e) => e.action === 'auth.sign_out_others'), 'signing out other devices is in the activity log');

// ── A restore keeps site settings and who is signed in ──
await call('PUT', '/api/admin/settings', { values: { SMTP_FROM: 'Before <before@example.com>' } }, admin);
r = await call('POST', '/api/backups', {}, admin);
const snap = (await call('GET', '/api/backups', null, admin)).j.backups.find((b) => b.filename === r.j.results[0].filename);
await call('PUT', '/api/admin/settings', { values: { SMTP_FROM: 'After <after@example.com>' } }, admin);
const fred3 = await login('fred', 'fredpass2');
ok((await call('POST', `/api/backups/${snap.id}/restore`, { confirm: 'RESTORE' }, admin)).s === 200, 'restore');
r = await call('GET', '/api/admin/settings', null, admin);
ok(field(r, 'SMTP_FROM').value === 'After <after@example.com>' && field(r, 'SMTP_PASS').set, 'site settings are as they were before the restore');
ok((await call('GET', '/api/auth/me', null, fred3)).s === 200, 'and a device signed in after the backup is still signed in');

await db.end();
await mail.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exitCode = fails ? 1 : 0;
