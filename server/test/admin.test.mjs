// Tests for Administration: the status page and "Needs attention", the error log, scheduled jobs,
// the release checklist and the changelog.
// Start the server on an EMPTY database with ADMIN_USERNAME=admin and ADMIN_PASSWORD=adminpass123, then:
//   BASE=http://localhost:3000 node server/test/admin.test.mjs
import fs from 'node:fs';
import path from 'node:path';

const B = process.env.BASE || 'http://localhost:3000';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
async function call(method, p, body, token) {
  const headers = token ? { authorization: 'Bearer ' + token } : {};
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(B + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
}
const admin = (await call('POST', '/api/auth/login', { username: 'admin', password: 'adminpass123' })).j.token;
await call('POST', '/api/users', { username: 'erin', password: 'erinpass1' }, admin);
const erin = (await call('POST', '/api/auth/login', { username: 'erin', password: 'erinpass1' })).j.token;
const titles = async () => (await call('GET', '/api/admin/attention', null, admin)).j.items.map((i) => i.title);

// ── Only admins ──
for (const p of ['/api/admin/status', '/api/admin/attention', '/api/admin/errors', '/api/admin/jobs', '/api/admin/checklist']) {
  ok((await call('GET', p, null, erin)).s === 403, `${p} is for admins only`);
}
ok((await call('POST', '/api/admin/jobs/receipt-tidy/run', null, erin)).s === 403, 'only admins run jobs');

// ── Status ──
let r = await call('GET', '/api/admin/status', null, admin);
ok(r.s === 200 && /^\d+\.\d+\.\d+$/.test(r.j.version) && r.j.uptimeSeconds >= 0 && r.j.database.sizeBytes > 0 && r.j.counts.users === 2
  && r.j.disk.totalBytes > 0 && Array.isArray(r.j.needsAttention), 'status: version, uptime, database, disk and counts');
const version = r.j.version;
ok(!(await titles()).some((t) => /error/.test(t)), 'nothing about errors while the log is empty');

// ── Error log ──
await call('POST', '/api/errors', { message: 'Boom in the app', stack: 'Error: Boom\n    at x (main.js:1:1)' }, erin);
await call('POST', '/api/errors', { message: 'Boom in the app', stack: 'Error: Boom\n    at x (main.js:1:1)' }, erin);
r = await call('GET', '/api/admin/errors', null, admin);
const boom = r.j.errors.find((e) => e.message === 'Boom in the app');
ok(boom && boom.count === 2 && boom.source === 'app' && boom.context.user === 'erin' && boom.stack.includes('main.js') && r.j.counts.open >= 1, 'errors are grouped with a count, context and stack');
ok((await titles()).includes(`${r.j.counts.open} unresolved error${r.j.counts.open === 1 ? '' : 's'}`), 'unresolved errors need attention');
r = await call('POST', `/api/admin/errors/${boom.id}/resolve`, null, admin);
ok(r.s === 200 && r.j.error.resolvedAt, 'resolve');
ok(!(await call('GET', '/api/admin/errors', null, admin)).j.errors.some((e) => e.id === boom.id)
  && (await call('GET', '/api/admin/errors?resolved=1', null, admin)).j.errors.some((e) => e.id === boom.id), 'a resolved error moves to the resolved list');
ok((await call('POST', `/api/admin/errors/${boom.id}/reopen`, null, admin)).j.error.resolvedAt === null, 'reopen');
await call('POST', `/api/admin/errors/${boom.id}/resolve`, null, admin);
await call('POST', '/api/errors', { message: 'Boom in the app', stack: 'Error: Boom\n    at x (main.js:1:1)' }, erin);
ok((await call('GET', '/api/admin/errors', null, admin)).j.errors.find((e) => e.id === boom.id)?.count === 3, 'it comes back if it happens again');
ok((await call('POST', '/api/admin/errors/999999/resolve', null, admin)).s === 404, 'unknown error');
const activity = (await call('GET', '/api/audit', null, admin)).j.entries.map((e) => e.action);
ok(activity.includes('error.resolve') && activity.includes('error.reopen'), 'resolving is in the activity log');

// ── A backup whose file has gone ──
r = await call('POST', '/api/backups', {}, admin);
const made = r.j.results[0];
fs.unlinkSync(made.location);
const backupId = (await call('GET', '/api/backups', null, admin)).j.backups.find((b) => b.filename === made.filename).id;
const before = (await call('GET', '/api/admin/errors', null, admin)).j.counts.open;
r = await call('GET', `/api/backups/${backupId}/download`, null, admin);
ok(r.s === 410 && /no longer in the backup folder/.test(r.j.error), 'a missing backup file is explained plainly');
ok((await call('GET', '/api/admin/errors', null, admin)).j.counts.open === before, 'and is not logged as a server error');

// ── Scheduled jobs ──
r = await call('GET', '/api/admin/jobs', null, admin);
const jobs = Object.fromEntries(r.j.jobs.map((j) => [j.id, j]));
ok(jobs.backup && jobs['receipt-tidy'] && jobs['security-tidy'], 'three jobs are listed');
ok(jobs.backup.schedule === 'off' && jobs.backup.nextRunAt === null, 'with BACKUP_TIME=off the backup has no next run');
ok(jobs['receipt-tidy'].lastRun?.trigger === 'start' && jobs['receipt-tidy'].lastRun.status === 'ok' && jobs['receipt-tidy'].nextRunAt, 'tidy-ups ran at start and are scheduled');
r = await call('POST', '/api/admin/jobs/receipt-tidy/run', null, admin);
ok(r.s === 200 && r.j.run.status === 'ok' && r.j.run.trigger === 'admin' && r.j.run.result, 'Run now');
r = await call('POST', '/api/admin/jobs/backup/run', null, admin);
ok(r.j.run.status === 'ok' && /saved to local/.test(r.j.run.result), 'Run now on the backup makes a backup');
ok((await call('GET', '/api/backups', null, admin)).j.backups[0].createdBy === 'admin', 'made by the admin who pressed it');
r = await call('GET', '/api/admin/jobs', null, admin);
ok(r.j.jobs.find((j) => j.id === 'receipt-tidy').recentRuns.length === 2, 'recent runs are listed');
ok((await call('POST', '/api/admin/jobs/nope/run', null, admin)).s === 404, 'unknown job');
ok((await call('GET', '/api/audit', null, admin)).j.entries.some((e) => e.action === 'job.run' && e.target === 'Database backup'), 'Run now is in the activity log');

// ── Release checklist ──
r = await call('GET', '/api/admin/checklist', null, admin);
const current = r.j.versions.find((v) => v.version === version);
ok(r.j.current === version && current && current.lines.length > 0 && current.lines.every((l) => l.key && l.text && l.person === null), 'the current version has Try it lines, none marked');
ok((await titles()).some((t) => t === `${current.lines.length} thing${current.lines.length === 1 ? '' : 's'} to try in version ${version}`), 'unchecked lines need attention');
const [first, second] = current.lines;
r = await call('PUT', '/api/admin/checklist', { version, key: first.key, result: 'pass', note: 'Fine on my phone' }, admin);
ok(r.s === 200 && r.j.result === 'pass', 'mark Pass');
await call('PUT', '/api/admin/checklist', { version, key: second.key, result: 'fail', note: 'Nothing happened' }, admin);
r = await call('GET', '/api/admin/checklist', null, admin);
const lines = r.j.versions.find((v) => v.version === version).lines;
ok(lines[0].person.result === 'pass' && lines[0].person.note === 'Fine on my phone' && lines[0].person.by === 'admin' && lines[1].person.result === 'fail', 'marks are stored with a note and who');
ok((await titles()).includes(`1 check failed for version ${version}`), 'a failed check needs attention');
ok((await call('PUT', '/api/admin/checklist', { version, key: second.key, result: null }, admin)).j.result === null, 'a mark can be cleared');
ok((await call('PUT', '/api/admin/checklist', { version, key: 'nope', result: 'pass' }, admin)).s === 404, 'unknown line');
ok((await call('PUT', '/api/admin/checklist', { version, key: first.key, result: 'maybe' }, admin)).s === 400, 'only pass or fail');
ok((await call('PUT', '/api/admin/checklist', { version: '0.0.1', key: first.key, result: 'pass' }, admin)).s === 404, 'unknown version');

// ── Changelog, for everyone ──
r = await call('GET', '/api/changelog', null, erin);
ok(r.s === 200 && r.j.current === version && r.j.versions[0].version === version && r.j.versions[0].sections.length, 'anyone signed in can read the changelog');
ok(!r.j.versions.some((v) => v.sections.some((s) => /try it/i.test(s.title))), 'without the Try it lines');
ok((await call('GET', '/api/changelog')).s === 401, 'but not signed out');

// ── A restore keeps job runs and checklist marks ──
const runsBefore = (await call('GET', '/api/admin/jobs', null, admin)).j.jobs.find((j) => j.id === 'receipt-tidy').recentRuns.length;
r = await call('POST', '/api/backups', {}, admin);
const snap = (await call('GET', '/api/backups', null, admin)).j.backups.find((b) => b.filename === r.j.results[0].filename);
await call('POST', '/api/admin/jobs/receipt-tidy/run', null, admin);
await call('PUT', '/api/admin/checklist', { version, key: second.key, result: 'pass' }, admin);
r = await call('POST', `/api/backups/${snap.id}/restore`, { confirm: 'RESTORE' }, admin);
ok(r.s === 200, 'restore');
const after = (await call('GET', '/api/admin/jobs', null, admin)).j.jobs.find((j) => j.id === 'receipt-tidy').recentRuns.length;
const marks = (await call('GET', '/api/admin/checklist', null, admin)).j.versions.find((v) => v.version === version).lines;
ok(after === Math.min(5, runsBefore + 1) && marks[1].person?.result === 'pass', 'job runs and checklist marks made after the backup are still there');
ok((await call('POST', '/api/admin/jobs/receipt-tidy/run', null, admin)).j.run.status === 'ok', 'and new runs are recorded after it');

// ── Updates without the updater (here: a Docker Compose install, and a stand-in for GitHub) ──
r = await call('GET', '/api/admin/updates', null, admin);
ok(r.j.present === false && r.j.kind === 'docker' && /docker compose up -d --build/.test(r.j.howTo), 'without the updater it says how to update this install');
const { createServer } = await import('node:http');
const github = createServer((req, res) => {
  if (req.url.endsWith('/CHANGELOG.md')) { res.end('# Changelog\n\n## [9.9.9] - 2027-01-01\n\n### Added\n- **A bright bar** when an update waits\n  for you.\n\n### Try it\n1. Look\n'); return; }
  res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ version: '9.9.9' }));
});
await new Promise((done) => github.listen(Number(new URL(process.env.UPDATE_CHECK_URL).port), '127.0.0.1', done));
r = await call('POST', '/api/admin/updates/check', null, admin);
ok(r.s === 200, 'Check now asks GitHub itself');
r = await call('GET', '/api/admin/updates', null, admin);
ok(r.j.latest.version === '9.9.9' && r.j.available === true && r.j.latest.checkedAt, 'and shows the newest version');
for (let i = 0; i < 20 && !r.j.whatsNew; i++) { await new Promise((done) => setTimeout(done, 100)); r = await call('GET', '/api/admin/updates', null, admin); }
ok(r.j.whatsNew === 'A bright bar when an update waits for you.', "and the first line of what's new in it, from its changelog");
ok((await titles()).includes('Version 9.9.9 is available'), 'Needs attention says a new version is out');
r = await call('POST', '/api/admin/updates/install', null, admin);
ok(r.s === 409 && /can't update itself.*docker compose/.test(r.j.error), 'Update now is refused with how to update instead');
ok((await call('POST', '/api/admin/updates/check', null, erin)).s === 403, 'only admins check');
github.close();

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exitCode = fails ? 1 : 0;
