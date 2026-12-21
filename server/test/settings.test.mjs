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

// fred signed out everywhere above; sign in again for the rest.
const fredNow = await login('fred', 'fredpass2');
// ── Feature flags ──
ok((await call('GET', '/api/admin/features', null, fredNow)).s === 403, 'feature flags are for admins only');
r = await call('GET', '/api/admin/features', null, admin);
ok(r.j.features.length === 6 && r.j.features.some((f) => f.name === 'receiptAi' || f.key === 'receiptAi' || f.id === 'receiptAi') && r.j.features.every((f) => f.on && f.title && f.describe), 'every feature starts on');
ok((await call('GET', '/api/auth/me', null, admin)).j.features.reportArchive === true, 'the app is told which features are on');
ok((await call('GET', '/api/auth/me', null, admin)).j.currency === 'GBP', 'currency starts as GBP');
ok((await call('PUT', '/api/admin/settings', { values: { CURRENCY: 'XYZ' } }, admin)).s === 400, 'an unknown currency is refused');
ok((await call('PUT', '/api/admin/settings', { values: { CURRENCY: 'EUR' } }, admin)).s === 200 && (await call('GET', '/api/auth/me', null, admin)).j.currency === 'EUR', 'the currency is saved and sent to the app');
await call('PUT', '/api/admin/settings', { values: { CURRENCY: null } }, admin);
r = await call('PUT', '/api/admin/features/reportArchive', { on: false }, admin);
ok(r.s === 200 && r.j.feature.on === false, 'switch the report archive off');
ok((await call('GET', '/api/report-archives', null, admin)).s === 404 && (await call('GET', '/api/auth/me', null, admin)).j.features.reportArchive === false, 'its endpoints answer 404 and the app hides it');
await call('PUT', '/api/admin/features/reportArchive', { on: true }, admin);
ok((await call('GET', '/api/report-archives', null, admin)).s === 200, 'and on again');
ok((await call('PUT', '/api/admin/features/nope', { on: false }, admin)).s === 404 && (await call('PUT', '/api/admin/features/invites', { on: 'no' }, admin)).s === 400, 'unknown feature or value');
ok((await call('GET', '/api/audit', null, admin)).j.entries.some((e) => e.action === 'feature.off' && e.target === 'Report archive'), 'switching is in the activity log');

// ── Invite by email ──
await call('PUT', '/api/admin/settings', { values: { SMTP_HOST: '127.0.0.1', SMTP_PORT: process.env.SINK_PORT, APP_URL: 'https://mileage.example.com' } }, admin);
ok((await call('POST', '/api/users/invite', { username: 'gina@example.com' }, fredNow)).s === 403, 'only admins invite');
ok((await call('POST', '/api/users/invite', { username: 'not-an-email' }, admin)).s === 400, 'an invite needs an email address');
let inviteMail = mail.next();
r = await call('POST', '/api/users/invite', { username: 'Gina@Example.com', displayName: 'Gina' }, admin);
let msg2 = await inviteMail;
ok(r.s === 201 && r.j.user.invitePending && r.j.user.username === 'gina@example.com', 'invited: the account exists, waiting');
const inviteLink = /https:\/\/mileage\.example\.com\/#invite\?token=([\w-]+)/.exec(msg2.text);
ok(msg2.to.includes('gina@example.com') && inviteLink && /7 days/.test(msg2.text), 'the email has a link that lasts 7 days');
ok((await call('POST', '/api/auth/login', { username: 'gina@example.com', password: 'anything-at-all' })).s === 401, "nobody can sign in before it's accepted");
ok((await call('POST', '/api/users/invite', { username: 'gina@example.com' }, admin)).s === 409, 'no second account for the same address');
inviteMail = mail.next();
const gina = (await call('GET', '/api/users', null, admin)).j.users.find((u) => u.username === 'gina@example.com');
ok((await call('POST', `/api/users/${gina.id}/invite`, null, admin)).s === 200, 'send it again');
const second = /#invite\?token=([\w-]+)/.exec((await inviteMail).text)[1];
ok((await call('POST', '/api/auth/reset', { token: inviteLink[1], newPassword: 'gina-pass-1', invite: true })).j.error?.includes('invite link has expired'), 'the first link stopped working');
r = await call('POST', '/api/auth/reset', { token: second, newPassword: 'gina-pass-1', invite: true });
ok(r.s === 200 && r.j.invite === true && r.j.username === 'gina@example.com', 'accepting sets the password');
ok(/Welcome to Mileage Tracker/.test((await mail.next()).text), 'accepting an invite sends the welcome email');
ok(!!(await login('gina@example.com', 'gina-pass-1')), 'and she can sign in');
ok((await call('GET', '/api/users', null, admin)).j.users.find((u) => u.username === 'gina@example.com').invitePending === false, 'no longer waiting');
ok((await call('POST', `/api/users/${gina.id}/invite`, null, admin)).s === 400, 'an accepted invite is not sent again');
const acts2 = (await call('GET', '/api/audit', null, admin)).j.entries.map((e) => e.action);
ok(acts2.includes('user.invite') && acts2.includes('user.invite_resent') && acts2.includes('auth.invite_accepted'), 'invites are in the activity log');
await call('PUT', '/api/admin/features/invites', { on: false }, admin);
ok((await call('POST', '/api/users/invite', { username: 'hal@example.com' }, admin)).s === 404, 'no invites while the feature is off');
await call('PUT', '/api/admin/features/invites', { on: true }, admin);

// ── Alerts ──
ok((await call('GET', '/api/admin/alerts', null, fredNow)).s === 403, 'alerts are for admins only');
await call('POST', '/api/admin/alerts/read', null, admin);
await call('PUT', '/api/admin/settings', { values: { ALERT_EMAIL: 'boss@example.com, ops@example.com' } }, admin);
ok((await call('PUT', '/api/admin/settings', { values: { ALERT_EMAIL: 'nope' } }, admin)).s === 400, 'alert addresses are checked');
const alertMail = mail.next();
await call('POST', '/api/errors', { message: 'Alert me please', stack: 'Error: x\n    at y (main.js:9:9)' }, fredNow);
const am = await alertMail;
ok(/New error in the app on a device/.test(am.text) && /^To: boss@example\.com, ops@example\.com/m.test(am.text) && /Alert me please/.test(am.text), 'a new error is emailed to the alert addresses');
r = await call('GET', '/api/admin/alerts', null, admin);
ok(r.j.unread === 1 && r.j.alerts[0].page === 'errors' && r.j.alerts[0].emailed, 'and is on the bell');
ok((await call('GET', '/api/admin/attention', null, admin)).j.unreadAlerts === 1, 'Settings gets the count');
await call('POST', '/api/errors', { message: 'Alert me please', stack: 'Error: x\n    at y (main.js:9:9)' }, fredNow);
ok((await call('GET', '/api/admin/alerts', null, admin)).j.unread === 1, 'a repeat of the same error is not a new alert');
await call('POST', '/api/admin/alerts/read', null, admin);
ok((await call('GET', '/api/admin/alerts', null, admin)).j.unread === 0, 'opening the bell marks them read');
r = await call('POST', '/api/admin/jobs/health-check/run', null, admin);
ok(r.j.run.status === 'ok', `the hourly health check runs: ${r.j.run.result}`);

// ── Updates (the folder shared with the updater on the container) ──
const UD = process.env.UPDATE_DIR;
const fsx = await import('node:fs');
r = await call('GET', '/api/admin/updates', null, admin);
ok(r.s === 200 && r.j.present && r.j.available && r.j.latest.version === '9.9.9' && !r.j.updaterQuiet, 'the update status comes from the updater');
ok((await call('GET', '/api/admin/attention', null, admin)).j.items.some((i) => i.title === 'Version 9.9.9 is available'), 'a new version is on the Status page');
ok(/UPDATE_MODE=auto\n/.test(fsx.readFileSync(`${UD}/config.env`, 'utf8')), 'the update settings are written for the updater, with automatic updates on by default');
await call('PUT', '/api/admin/settings', { values: { UPDATE_MODE: 'notify', UPDATE_TIME: '04:15', UPDATE_UNTIL: '06:00' } }, admin);
ok(/UPDATE_MODE=notify\nUPDATE_TIME=04:15\nUPDATE_UNTIL=06:00\nUPDATE_BRANCH=main/.test(fsx.readFileSync(`${UD}/config.env`, 'utf8')), 'and rewritten when they change');
ok((await call('PUT', '/api/admin/settings', { values: { UPDATE_UNTIL: '6am' } }, admin)).s === 400, 'the end of the window is checked');

// A safe moment: the app tells the updater what it's doing.
const readyTxt = () => fsx.readFileSync(`${UD}/ready.txt`, 'utf8');
ok(/^at=\d+\n/.test(readyTxt()) && Math.abs(Number(readyTxt().match(/^at=(\d+)/)[1]) - Date.now() / 1000) < 120, 'the app tells the updater whether now is a safe moment');
ok(/^wait=Someone changed something/m.test(readyTxt()), 'someone changing something is a reason to wait');
r = await call('GET', '/api/admin/updates', null, admin);
ok(r.j.appWaitsFor.some((w) => /^Someone changed something/.test(w)), 'and shows on the Status page');
await call('PUT', '/api/admin/settings', { values: { MAINTENANCE_MODE: 'true' } }, admin);
ok(/^wait=Maintenance mode is on\.$/m.test(readyTxt()), 'so does maintenance mode, straight away');
await call('PUT', '/api/admin/settings', { values: { MAINTENANCE_MODE: null } }, admin);
ok(!/Maintenance mode/.test(readyTxt()), 'until it is off');
ok((await call('PUT', '/api/admin/settings', { values: { UPDATE_MODE: 'sometimes' } }, admin)).s === 400, 'update mode is checked');
ok((await call('POST', '/api/admin/updates/install', null, fredNow)).s === 403, 'only admins update');
r = await call('POST', '/api/admin/updates/check', null, admin);
ok(r.s === 200 && /action=check\nby=admin/.test(fsx.readFileSync(`${UD}/request`, 'utf8')), 'Check now leaves a request for the updater');
ok((await call('GET', '/api/admin/updates', null, admin)).j.waiting, 'which shows as waiting');
fsx.unlinkSync(`${UD}/request`);
r = await call('POST', '/api/admin/updates/install', null, admin);
ok(r.s === 200 && /action=install/.test(fsx.readFileSync(`${UD}/request`, 'utf8')), 'Update now');
ok((await call('GET', '/api/audit', null, admin)).j.entries.some((e) => e.action === 'update.install' && e.target === '9.9.9'), 'and is in the activity log');
ok((await call('POST', '/api/admin/updates/check', null, admin)).s === 409, "the updater isn't asked twice at once");
fsx.unlinkSync(`${UD}/request`);
r = await call('GET', '/api/admin/updates', null, admin);
ok(r.j.versions.length === 2 && r.j.versions[0].current, 'the kept versions come from the updater');
ok((await call('POST', '/api/admin/updates/goback', { tag: 'keep-aaa' }, admin)).s === 400, "the running version can't be gone back to");
ok((await call('POST', '/api/admin/updates/goback', { tag: 'keep-zzz' }, admin)).s === 400, 'nor one that is not kept');
ok((await call('POST', '/api/admin/updates/goback', { tag: 'keep-v0.9.0' }, fredNow)).s === 403, 'only admins go back');
r = await call('POST', '/api/admin/updates/goback', { tag: 'keep-v0.9.0' }, admin);
ok(r.s === 200 && /action=goback\ntag=keep-v0\.9\.0\nby=admin/.test(fsx.readFileSync(`${UD}/request`, 'utf8')), 'Go back to this version leaves a request for the updater');
ok((await call('GET', '/api/audit', null, admin)).j.entries.some((e) => e.action === 'update.goback' && e.target === '0.9.0'), 'which is in the activity log');
fsx.unlinkSync(`${UD}/request`);
const st = JSON.parse(fsx.readFileSync(`${UD}/status.json`, 'utf8'));
fsx.writeFileSync(`${UD}/status.json`, JSON.stringify({ ...st, updatedAt: new Date(Date.now() - 3600e3).toISOString(), lastUpdate: { at: new Date().toISOString(), ok: false, message: 'Version 9.9.9 did not start in three minutes. Went back to 1.0.0' } }));
const titles2 = (await call('GET', '/api/admin/attention', null, admin)).j.items.map((i) => i.title);
ok(titles2.includes("The updater isn't answering"), 'an updater that has gone quiet needs attention');
fsx.writeFileSync(`${UD}/status.json`, JSON.stringify({ ...st, updatedAt: new Date().toISOString(), lastUpdate: { at: new Date().toISOString(), ok: false, message: 'Version 9.9.9 did not start in three minutes. Went back to 1.0.0' } }));
ok((await call('GET', '/api/admin/attention', null, admin)).j.items.some((i) => i.title === 'The last update failed'), 'and so does a failed update');

// Going back holds automatic updates until an admin resumes them.
ok((await call('POST', '/api/admin/updates/resume', null, admin)).s === 409, "nothing to resume when they aren't held");
fsx.writeFileSync(`${UD}/status.json`, JSON.stringify({ ...st, updatedAt: new Date().toISOString(), held: true, hold: { at: new Date().toISOString(), by: 'admin', from: '1.1.0', to: '1.0.0' } }));
r = await call('GET', '/api/admin/updates', null, admin);
ok(r.j.held && r.j.canResume && r.j.hold.to === '1.0.0', 'a hold shows on the Status page');
ok((await call('GET', '/api/admin/attention', null, admin)).j.items.some((i) => i.title === 'Automatic updates are held since going back to 1.0.0'), 'and needs attention');
ok((await call('POST', '/api/admin/updates/resume', null, fredNow)).s === 403, 'only admins resume');
r = await call('POST', '/api/admin/updates/resume', null, admin);
ok(r.s === 200 && /action=resume\nby=admin/.test(fsx.readFileSync(`${UD}/request`, 'utf8')), 'Resume automatic updates leaves a request for the updater');
ok((await call('GET', '/api/audit', null, admin)).j.entries.some((e) => e.action === 'update.resume'), 'which is in the activity log');
fsx.unlinkSync(`${UD}/request`);

// A kept version older than the database's format can't be gone back to.
ok((await (await fetch(`${B}/api/health`)).json()).database === 1, 'the health check says the database format');
await db.query("UPDATE meta SET value='2' WHERE key='database_format'");
r = await call('GET', '/api/admin/updates', null, admin);
ok(r.j.database === 2 && r.j.versions.find((v) => v.tag === 'keep-v0.9.0').readsDatabase === false, "a version that can't read the database is marked");
r = await call('POST', '/api/admin/updates/goback', { tag: 'keep-v0.9.0' }, admin);
ok(r.s === 409 && /can't read the database/.test(r.j.error) && !fsx.existsSync(`${UD}/request`), 'and going back to it is refused');
await db.query("UPDATE meta SET value='1' WHERE key='database_format'");
fsx.writeFileSync(`${UD}/status.json`, JSON.stringify({ ...st, updatedAt: new Date().toISOString(), lastUpdate: { at: new Date().toISOString(), ok: false, message: 'Version 9.9.9 did not start in three minutes. Went back to 1.0.0' } }));

await call('POST', '/api/admin/jobs/health-check/run', null, admin);
const updAlerts = (await call('GET', '/api/admin/alerts', null, admin)).j.alerts.map((a) => a.title);
ok(updAlerts.includes('Version 9.9.9 is available') && updAlerts.includes('An update failed'), 'the health check raises alerts for both');
await call('PUT', '/api/admin/settings', { values: { UPDATE_MODE: null, UPDATE_TIME: null, UPDATE_UNTIL: null } }, admin);

// ── SMB share (only where a test share is given: SMB_TEST_SHARE, SMB_TEST_USER, SMB_TEST_PASSWORD) ──
if (process.env.SMB_TEST_SHARE) {
  ok((await call('PUT', '/api/admin/settings', { values: { SMB_SHARE: 'server/share' } }, admin)).s === 400, 'the share must look like //server/share');
  await call('PUT', '/api/admin/settings', { values: { SMB_SHARE: process.env.SMB_TEST_SHARE, SMB_FOLDER: 'mileage/backups', SMB_USER: process.env.SMB_TEST_USER, SMB_PASSWORD: 'wrong-password' } }, admin);
  r = await call('POST', '/api/admin/settings/test-smb', null, admin);
  ok(r.s === 400 && /wrong user name or password/.test(r.j.error), 'a wrong SMB password is explained');
  await call('PUT', '/api/admin/settings', { values: { SMB_PASSWORD: process.env.SMB_TEST_PASSWORD } }, admin);
  r = await call('POST', '/api/admin/settings/test-smb', null, admin);
  ok(r.s === 200 && /mileage\/backups/.test(r.j.message), 'Test SMB');
  await call('PUT', '/api/admin/settings', { values: { BACKUP_TARGET: 'local,smb' } }, admin);
  r = await call('POST', '/api/backups', {}, admin);
  const smbRow = r.j.results.find((x) => x.target === 'smb');
  ok(r.j.results.length === 2 && smbRow?.status === 'ok' && smbRow.location.startsWith(`smb:${process.env.SMB_TEST_SHARE}/mileage/backups/mileage-`), 'a backup goes to the folder and the SMB share');
  const smbEntry = (await call('GET', '/api/backups', null, admin)).j.backups.find((b) => b.target === 'smb');
  const dl = await fetch(`${B}/api/backups/${smbEntry.id}/download`, { headers: { authorization: 'Bearer ' + admin } });
  ok(dl.status === 200 && Buffer.from(await dl.arrayBuffer()).subarray(0, 5).toString() === 'PGDMP', 'and downloads back from the share');
  await call('PUT', '/api/backups/settings', { keep: 1 }, admin);
  await call('POST', '/api/backups', {}, admin);
  const left = (await call('GET', '/api/backups', null, admin)).j.backups.filter((b) => b.target === 'smb' && b.status === 'ok');
  ok(left.length === 1 && left[0].id !== smbEntry.id, 'older backups on the share are deleted beyond the number to keep');
  ok((await call('DELETE', `/api/backups/${left[0].id}`, null, admin)).j.fileDeleted === true, 'and one can be deleted by hand');
  await call('PUT', '/api/backups/settings', { keep: 30 }, admin);
  await call('PUT', '/api/admin/settings', { values: { BACKUP_TARGET: null, SMB_SHARE: null, SMB_FOLDER: null, SMB_USER: null, SMB_PASSWORD: null } }, admin);
} else {
  console.log('SKIP SMB share: set SMB_TEST_SHARE, SMB_TEST_USER and SMB_TEST_PASSWORD to test against a real share');
}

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
