// Tests for Administration: the status page and "Needs attention", the error log, scheduled jobs,
// the release checklist and the changelog.
// Start the server on an EMPTY database with ADMIN_USERNAME=admin and ADMIN_PASSWORD=adminpass123, then:
//   BASE=http://localhost:3000 node server/test/admin.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { networkManager } from './network-manager.mjs';

const B = process.env.BASE || 'http://localhost:3000';
const nm = networkManager(B, process.env.TAVVI_APP_KEY);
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
for (const p of ['/api/admin/status', '/api/admin/attention', '/api/admin/jobs']) {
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
let open = await nm.errors();
const boom = open.find((e) => e.message === 'Boom in the app');
const whole = (await nm.hub('GET', `/errors/${boom.id}`)).j;
ok(boom.count === 2 && boom.source === 'app' && whole.context.user === 'erin' && whole.stack.includes('main.js'), 'errors are grouped with a count, context and stack');
ok((await titles()).includes(`${open.length} unresolved error${open.length === 1 ? '' : 's'}`), 'unresolved errors need attention');
r = await nm.hub('POST', `/errors/${boom.id}/resolve`, {});
ok(r.s === 200 && r.j.error.resolved_at, 'resolve');
ok(!(await nm.errors()).some((e) => e.id === boom.id) && (await nm.errors('resolved')).some((e) => e.id === boom.id), 'a resolved error moves to the resolved list');
ok((await nm.hub('POST', `/errors/${boom.id}/reopen`, {})).j.error.resolved_at === null, 'reopen');
await nm.hub('POST', `/errors/${boom.id}/resolve`, {});
await call('POST', '/api/errors', { message: 'Boom in the app', stack: 'Error: Boom\n    at x (main.js:1:1)' }, erin);
ok((await nm.errors()).find((e) => e.id === boom.id)?.count === 3, 'it comes back if it happens again');
ok((await nm.hub('POST', '/errors/999999/resolve', {})).s === 404, 'unknown error');
const activity = (await nm.activity()).map((e) => e.action);
ok(activity.includes('error.resolve') && activity.includes('error.reopen'), 'resolving is in the activity log');

// ── A backup whose file has gone ──
r = await call('POST', '/api/backups', {}, admin);
const made = r.j.results[0];
fs.unlinkSync(made.location);
const backupId = (await call('GET', '/api/backups', null, admin)).j.backups.find((b) => b.filename === made.filename).id;
const before = (await nm.errors()).length;
r = await call('GET', `/api/backups/${backupId}/download`, null, admin);
ok(r.s === 410 && /no longer in the backup folder/.test(r.j.error), 'a missing backup file is explained plainly');
ok((await nm.errors()).length === before, 'and is not logged as a server error');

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
ok((await nm.activity()).some((e) => e.action === 'job.run' && e.target === 'Database backup'), 'Run now is in the activity log');

// ── Release checklist ──
const lines = await nm.checklist();
ok(lines.length > 0 && lines.every((l) => l.version === version && l.id && l.text && l.mark === null), 'the current version has Try it lines, none marked');
ok((await titles()).some((t) => t === `${lines.length} thing${lines.length === 1 ? '' : 's'} to try in version ${version}`), 'unchecked lines need attention');
const [first, second] = lines;
r = await nm.mark(first.id, 'pass', 'Fine on my phone');
ok(r.s === 200 && r.j.line.result === 'pass', 'mark Pass');
await nm.mark(second.id, 'fail', 'Nothing happened');
const marked = await nm.checklist();
ok(marked[0].mark.result === 'pass' && marked[0].mark.note === 'Fine on my phone' && marked[0].mark.by === 'Network Manager: Owner' && marked[1].mark.result === 'fail', 'marks are stored with a note and who');
ok((await titles()).includes(`1 check failed for version ${version}`), 'a failed check needs attention');
ok((await nm.mark(second.id, null)).j.line.result === null, 'a mark can be cleared');
ok((await nm.mark('nope', 'pass')).s === 404, 'unknown line');
ok((await nm.mark(first.id, 'maybe')).s === 400, 'only pass or fail');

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
await nm.mark(second.id, 'pass');
r = await call('POST', `/api/backups/${snap.id}/restore`, { confirm: 'RESTORE' }, admin);
ok(r.s === 200, 'restore');
const after = (await call('GET', '/api/admin/jobs', null, admin)).j.jobs.find((j) => j.id === 'receipt-tidy').recentRuns.length;
const marks = await nm.checklist();
ok(after === Math.min(5, runsBefore + 1) && marks[1].mark?.result === 'pass', 'job runs and checklist marks made after the backup are still there');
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
r = await nm.hub('POST', '/updates/check', {});
ok(r.s === 200, 'Check now asks GitHub itself');
r = await call('GET', '/api/admin/updates', null, admin);
ok(r.j.latest.version === '9.9.9' && r.j.available === true && r.j.latest.checkedAt, 'and shows the newest version');
for (let i = 0; i < 20 && !r.j.whatsNew; i++) { await new Promise((done) => setTimeout(done, 100)); r = await call('GET', '/api/admin/updates', null, admin); }
ok(r.j.whatsNew === 'A bright bar when an update waits for you.', "and the first line of what's new in it, from its changelog");
ok((await titles()).includes('Version 9.9.9 is available'), 'Needs attention says a new version is out');
r = await nm.hub('POST', '/updates/install', {});
ok(r.s === 409 && /can't update itself.*docker compose/.test(r.j.error), 'Update now is refused with how to update instead');
github.close();

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exitCode = fails ? 1 : 0;
