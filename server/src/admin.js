// Administration: the status page and its "Needs attention" list, the error log, scheduled jobs,
// the release checklist, and the changelog (which every signed-in person can read).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query } from './db.js';
import { HttpError } from './http.js';
import { authenticate, authenticateAdmin } from './auth.js';
import { api } from './api.js';
import { audit } from './audit.js';
import { BACKUP_DIR, exclusive, backupSchedule, defaultTargets, getKeep, s3Configured, testS3, smbConfigured, testSmb } from './backup.js';
import { checkEmailAuth } from './emailauth.js';
import { mailConfigured, smtpConfigured, sendBranded, appUrl } from './mail.js';
import {
  FEATURES, feature, FIELDS, describeSettings, setting, saveSettings, keySource, unreadableSecrets, maintenanceOn, maintenanceMessage,
} from './settings.js';
import { JOBS, findJob, listJobs, runJob } from './jobs.js';
import { changelog, checklistLines, lineKey } from './changelog.js';
import { alertOut, unreadAlerts } from './alerts.js';
import { updateStatus, requestUpdate } from './updates.js';
import { netdb } from './networkdb.js';
import { queueEvent, outboxState } from './outbox.js';
import { appKey } from './tavviapi.js';
import { test as kbTest, configured as kbConfigured, lastTest as kbLast } from './knowledgebank.js';

export const VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
const STARTED_AT = new Date();
const HOUR = 3600 * 1000;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

// ───────────────────────── Status and "Needs attention" ─────────────────────────

async function diskSpace() {
  try {
    const dir = fs.existsSync(BACKUP_DIR) ? BACKUP_DIR : '/';
    const s = await fsp.statfs(dir);
    return { path: dir, freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
  } catch { return null; }
}

/** The release checklist with each line's marks: [{ version, date, lines: [{ key, text, person, claude }] }]. */
export async function checklist() {
  const versions = checklistLines();
  const { rows } = await query('SELECT * FROM checklist_marks');
  const mark = (r) => (r ? { result: r.result, note: r.note, by: r.marked_by, at: r.marked_at } : null);
  return versions.map((v) => ({
    ...v,
    lines: v.lines.map((l) => {
      const mine = rows.filter((r) => r.version === v.version && r.line_key === l.key);
      return { ...l, person: mark(mine.find((r) => r.checker === 'person')), claude: mark(mine.find((r) => r.checker === 'claude')) };
    }),
  }));
}

/**
 * What an admin should look at, most serious first. Each item: { level: 'error'|'warn'|'info', title, detail, page }.
 * `page` is the app screen that deals with it.
 */
export async function needsAttention() {
  const items = [];
  const add = (level, title, detail, page) => items.push({ level, title, detail, page });

  if (maintenanceOn()) add('warn', 'Maintenance mode is on', 'Only admins can use the server. Turn it off on Site settings.', 'site-settings');
  const unreadable = unreadableSecrets();
  if (unreadable.length) {
    add('error', "Saved keys can't be read", `${unreadable.join(', ')}: ${keySource()} has changed since they were saved. Enter them again on Site settings.`, 'site-settings');
  }

  const { rows: [err] } = await query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE last_at > now() - interval '1 day')::int AS recent,
    max(last_at) AS last FROM error_log WHERE resolved_at IS NULL`);
  if (err.n) {
    add(err.recent ? 'error' : 'warn', `${plural(err.n, 'unresolved error')}`,
      err.recent ? `${err.recent} seen in the last day.` : 'None in the last day. Resolve the ones that are dealt with.', 'errors');
  }

  const { rows: [b] } = await query(`SELECT
    (SELECT max(created_at) FROM backups WHERE status='ok') AS last_ok,
    (SELECT row_to_json(x) FROM (SELECT created_at, error, target FROM backups WHERE status='failed' ORDER BY created_at DESC LIMIT 1) x) AS last_failed`);
  if (b.last_failed && (!b.last_ok || new Date(b.last_failed.created_at) > b.last_ok)) {
    add('error', 'The last backup failed', `${b.last_failed.target}: ${b.last_failed.error}`, 'backups');
  }
  if (backupSchedule() !== 'off' && !netdb.onNetwork()) {
    if (!b.last_ok) add('warn', 'No backup has been made yet', 'Run one now from Backups.', 'backups');
    else if (Date.now() - new Date(b.last_ok) > 36 * HOUR) add('warn', 'No backup for over a day', `The last good one was ${new Date(b.last_ok).toISOString().slice(0, 16).replace('T', ' ')} UTC.`, 'backups');
  }

  for (const job of await listJobs()) {
    if (job.id !== 'backup' && job.lastRun?.status === 'failed') add('warn', `${job.name} failed`, job.lastRun.result, 'jobs');
  }

  const disk = await diskSpace();
  if (disk && disk.totalBytes && (disk.freeBytes < 1024 ** 3 || disk.freeBytes / disk.totalBytes < 0.1)) {
    add(disk.freeBytes < 256 * 1024 ** 2 ? 'error' : 'warn', 'Disk nearly full', `${gb(disk.freeBytes)} free of ${gb(disk.totalBytes)} where backups are kept.`, 'status');
  }

  const { rows: [c] } = await query(`SELECT (SELECT count(*)::int FROM change_requests WHERE status='pending') AS requests,
    (SELECT count(*)::int FROM suggestions WHERE status='new') AS suggestions`);
  if (c.requests) add('warn', `${plural(c.requests, 'change')} from Claude waiting for approval`, 'Approve or reject them.', 'connector');

  const current = (await checklist()).find((v) => v.version === VERSION);
  if (current) {
    const failed = current.lines.filter((l) => l.person?.result === 'fail').length;
    const unchecked = current.lines.filter((l) => !l.person).length;
    if (failed) add('warn', `${plural(failed, 'check')} failed for version ${VERSION}`, 'See the release checklist.', 'checklist');
    if (unchecked) add('info', `${plural(unchecked, 'thing')} to try in version ${VERSION}`, 'Mark each one Pass or Fail on the release checklist.', 'checklist');
  }
  if (c.suggestions) add('info', `${plural(c.suggestions, 'suggestion')} from Claude`, 'Read them, then add them to the roadmap or dismiss them.', 'connector');

  const u = await updateStatus();
  if (u.present) {
    if (u.updaterQuiet) add('warn', "The updater isn't answering", 'Check the mileage-update timer on the container: systemctl status mileage-update.timer', 'status');
    else if (u.lastUpdate?.at && !u.lastUpdate.ok && Date.now() - Date.parse(u.lastUpdate.at) < 7 * 86400000) add('warn', 'The last update failed', u.lastUpdate.message, 'status');
    if (u.hold) add('warn', `Automatic updates are held since going back to ${u.hold.to}`, 'Resume them on the Status page when the newer version is fixed, or install one by hand.', 'status');
    if (u.available) add('info', `Version ${u.latest.version} is available`, u.mode === 'auto' && !u.held ? (u.autoWait?.reasons?.length ? `Waiting for a safe moment: ${u.autoWait.reasons[0]}` : `It installs itself at a safe moment from ${u.window?.from || u.time}, or update now from the Status page.`) : 'Update from the Status page.', 'status');
  }

  else if (u.available) add('info', `Version ${u.latest.version} is available`, u.howTo, 'status');

  const kb = kbLast();
  if (kb && !kb.ok) add('warn', "The Knowledge Bank isn't answering", `${kb.error}. Check the Tavvi.app app key on Site settings, then Test.`, 'site-settings');

  if (appKey()) {
    const o = await outboxState();
    if (o.waited_minutes >= 60) add('warn', "The Network Manager isn't getting this app's events", `${plural(o.waiting, 'event')} waiting, the oldest for ${plural(Math.floor(o.waited_minutes / 60), 'hour')}. ${o.last_error || ''} They are kept and tried again.`.trim(), 'site-settings');
  }

  const order = { error: 0, warn: 1, info: 2 };
  return items.sort((x, y) => order[x.level] - order[y.level]);
}

export async function statusReport() {
  const { rows: [db] } = await query(`SELECT current_setting('server_version') AS version, pg_database_size(current_database())::bigint AS size,
    (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM users WHERE is_active) AS active_users,
    (SELECT count(*)::int FROM trips WHERE NOT deleted) AS journeys, (SELECT count(*)::int FROM fuel_purchases WHERE NOT deleted) AS fuel,
    (SELECT count(*)::int FROM receipt_files) AS receipts`);
  const disk = await diskSpace();
  return {
    needsAttention: await needsAttention(),
    updates: await updateStatus(),
    knowledgeBank: { configured: kbConfigured(), last: kbLast() },
    version: VERSION, startedAt: STARTED_AT, uptimeSeconds: Math.round(process.uptime()),
    server: { node: process.version, platform: `${os.type()} ${os.release()}`, memoryBytes: process.memoryUsage().rss, timeZone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone },
    database: { version: db.version, sizeBytes: Number(db.size), inUse: netdb.inUse() },
    disk,
    counts: { users: db.users, canSignIn: db.active_users, journeys: db.journeys, fuelPurchases: db.fuel, receiptPhotos: db.receipts },
    backups: { schedule: backupSchedule(), places: defaultTargets(), keep: await getKeep() },
    configured: { passwordResetEmail: mailConfigured(), s3: s3Configured(), smb: smbConfigured() },
    maintenance: maintenanceOn(),
  };
}

api.get('/api/admin/status', async (req) => {
  await authenticateAdmin(req);
  return statusReport();
});

/** Just the attention list, for the badge on Settings. */
api.get('/api/admin/attention', async (req) => {
  await authenticateAdmin(req);
  return { items: await needsAttention(), unreadAlerts: await unreadAlerts() };
});

// ───────────────────────── Site settings ─────────────────────────

api.get('/api/admin/settings', async (req) => {
  await authenticateAdmin(req);
  return {
    fields: describeSettings(),
    encryptionKey: keySource(),
    maintenance: { on: maintenanceOn(), message: maintenanceMessage() },
    email: { configured: smtpConfigured(), passwordReset: mailConfigured(), appUrl: appUrl() },
    s3: { configured: s3Configured() },
    smb: { configured: smbConfigured() },
    updater: (await updateStatus()).present,
    knowledgeBank: { configured: kbConfigured(), last: kbLast() },
  };
});

/** Save some settings: { values: { NAME: value } }. A secret left out is unchanged; null or '' clears a saved value. */
api.put('/api/admin/settings', async (req) => {
  const me = await authenticateAdmin(req);
  const values = req.body?.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new HttpError(400, 'Send the settings to save as values');
  const changed = await saveSettings(values, me.username);
  if (changed.length) {
    // Names only: never the values, which may be passwords or keys.
    await audit(me, 'settings.change', { target: changed.join(', '), detail: { changed }, ip: req.ip });
    if (changed.includes('MAINTENANCE_MODE')) {
      await audit(me, maintenanceOn() ? 'maintenance.on' : 'maintenance.off', { ip: req.ip });
    }
  }
  return { changed, fields: describeSettings() };
});

// The network database (networkdb.js): whether it answers, its settings again, a copy, and moving onto it or back.
api.get('/api/admin/network-database', async (req) => {
  await authenticateAdmin(req);
  return netdb.status();
});
api.post('/api/admin/network-database', async (req) => {
  const me = await authenticateAdmin(req);
  const action = req.body?.action;
  if (action === 'refresh') {
    try { await netdb.fetchSettings(); } catch (e) { throw new HttpError(502, e.message); }
    await audit(me, 'netdb.refreshed', { ip: req.ip });
    return netdb.status();
  }
  const run = { copy: netdb.copy, 'use-network': netdb.useNetwork, 'use-own': netdb.useOwn }[action];
  if (!run) throw new HttpError(400, 'action is refresh, copy, use-network or use-own');
  return exclusive(async () => {
    let r;
    try { r = await run(me.username); } catch (e) { throw new HttpError(409, e.message); }
    if (!r.ok) throw new HttpError(502, r.error);
    // Nothing more is written here after a move: the database it left is closed to changes and the app is restarting.
    return r;
  });
});

/** Look up SPF, DKIM and DMARC for the address mail is sent from. */
api.get('/api/admin/email-auth', async (req) => {
  await authenticateAdmin(req);
  return checkEmailAuth();
});

api.post('/api/admin/settings/test-email', async (req) => {
  const me = await authenticateAdmin(req);
  const to = String(req.body?.to ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new HttpError(400, 'Enter the email address to send the test to');
  if (!smtpConfigured()) throw new HttpError(400, 'Set the mail server first');
  try {
    await sendBranded({
      to, subject: 'Mileage Tracker test email', heading: 'Email works',
      paragraphs: [`This is a test from Mileage Tracker${appUrl() ? ` at ${appUrl()}` : ''}, sent by ${me.username}.`],
      reason: 'You get it because an administrator sent a test to this address.',
    });
  } catch (e) {
    await audit(me, 'settings.test_email', { target: to, detail: { ok: false }, ip: req.ip });
    throw new HttpError(400, `The mail server didn't accept it: ${e.message}`);
  }
  await audit(me, 'settings.test_email', { target: to, detail: { ok: true }, ip: req.ip });
  return { ok: true, message: `Sent to ${to}` };
});

api.post('/api/admin/settings/test-s3', async (req) => {
  const me = await authenticateAdmin(req);
  try {
    const message = await testS3();
    return { ok: true, message };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, `S3 didn't work: ${e.message}`);
  } finally {
    await audit(me, 'settings.test_s3', { ip: req.ip });
  }
});

// ───────────────────────── Updates ─────────────────────────

api.get('/api/admin/updates', async (req) => {
  await authenticateAdmin(req);
  return updateStatus();
});

for (const action of ['check', 'install', 'goback', 'resume']) {
  api.post(`/api/admin/updates/${action}`, async (req) => {
    const me = await authenticateAdmin(req);
    const tag = String(req.body?.tag ?? '');
    const out = await requestUpdate(action, me.username, tag);
    const s = await updateStatus();
    const target = action === 'install' ? s.latest?.version : action === 'goback' ? s.versions?.find((v) => v.tag === tag)?.version : '';
    await audit(me, `update.${action}`, { target: target || '', ip: req.ip });
    return out;
  });
}

// ───────────────────────── Alerts (the bell) ─────────────────────────

api.get('/api/admin/alerts', async (req) => {
  await authenticateAdmin(req);
  const { rows } = await query('SELECT * FROM alerts ORDER BY id DESC LIMIT 100');
  return { alerts: rows.map(alertOut), unread: await unreadAlerts(), emailTo: (setting('ALERT_EMAIL') || '').trim() || null };
});

/** Opening the alerts screen marks them read; the next one of each kind can then be raised again. */
api.post('/api/admin/alerts/read', async (req) => {
  await authenticateAdmin(req);
  await query('UPDATE alerts SET read_at=now() WHERE read_at IS NULL');
  return { unread: 0 };
});

// ───────────────────────── Feature flags ─────────────────────────

export const featureList = () => Object.entries(FEATURES).map(([name, f]) => ({ name, title: f.name, describe: f.describe, on: feature(name) }));

/** Switch a feature on or off. Used by the app and by an approved request from Claude. */
export async function setFeature(name, on, admin, ip) {
  const f = FEATURES[name];
  if (!f) throw new HttpError(404, `There is no feature called "${name}"`);
  if (typeof on !== 'boolean') throw new HttpError(400, 'on must be true or false');
  await saveSettings({ [f.key]: on ? null : 'false' }, admin.username);
  await audit(admin, on ? 'feature.on' : 'feature.off', { target: f.name, ip });
  return featureList().find((x) => x.name === name);
}

api.get('/api/admin/features', async (req) => {
  await authenticateAdmin(req);
  return { features: featureList() };
});

api.put('/api/admin/features/:name', async (req) => {
  const me = await authenticateAdmin(req);
  return { feature: await setFeature(req.params.name, req.body?.on, me, req.ip) };
});

api.post('/api/admin/settings/test-knowledge-bank', async (req) => {
  const me = await authenticateAdmin(req);
  const r = await kbTest();
  await audit(me, 'settings.test_knowledge_bank', { ip: req.ip });
  if (!r.ok) throw new HttpError(400, r.error);
  return r;
});

api.post('/api/admin/settings/test-smb', async (req) => {
  const me = await authenticateAdmin(req);
  try {
    return { ok: true, message: await testSmb() };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, `The SMB share didn't work: ${e.message}`);
  } finally {
    await audit(me, 'settings.test_smb', { ip: req.ip });
  }
});

// ───────────────────────── Error log ─────────────────────────

export const errorOut = (e) => ({
  id: Number(e.id), source: e.source, message: e.message, stack: e.stack, context: e.context, count: e.count,
  firstAt: e.first_at, lastAt: e.last_at, resolvedAt: e.resolved_at,
});

api.get('/api/admin/errors', async (req) => {
  await authenticateAdmin(req);
  const resolved = req.url.searchParams.get('resolved') === '1';
  const { rows } = await query(
    `SELECT * FROM error_log WHERE ($1 AND resolved_at IS NOT NULL) OR (NOT $1 AND resolved_at IS NULL) ORDER BY last_at DESC LIMIT 200`, [resolved]);
  const { rows: [n] } = await query('SELECT count(*) FILTER (WHERE resolved_at IS NULL)::int AS open, count(*) FILTER (WHERE resolved_at IS NOT NULL)::int AS resolved FROM error_log');
  return { errors: rows.map(errorOut), counts: n };
});

for (const [action, resolve] of [['resolve', true], ['reopen', false]]) {
  api.post(`/api/admin/errors/:id/${action}`, async (req) => {
    const me = await authenticateAdmin(req);
    const { rows } = await query(
      `UPDATE error_log SET resolved_at = ${resolve ? 'now()' : 'NULL'} WHERE id=$1 RETURNING *`, [Number(req.params.id) || 0]);
    if (!rows[0]) throw new HttpError(404, 'That error is no longer in the log');
    await queueEvent(resolve ? 'error.resolved' : 'error.reopened', { id: String(rows[0].id), message: rows[0].message, by: me.username });
    await audit(me, resolve ? 'error.resolve' : 'error.reopen', { target: rows[0].message.slice(0, 200), ip: req.ip });
    return { error: errorOut(rows[0]) };
  });
}

// ───────────────────────── Scheduled jobs ─────────────────────────

api.get('/api/admin/jobs', async (req) => {
  await authenticateAdmin(req);
  return { jobs: await listJobs() };
});

api.post('/api/admin/jobs/:id/run', async (req) => {
  const me = await authenticateAdmin(req);
  const job = findJob(req.params.id);
  const run = await runJob(job, me.username);
  await audit(me, 'job.run', { target: job.name, detail: { status: run.status, result: run.result }, ip: req.ip });
  return { run };
});

// ───────────────────────── Release checklist ─────────────────────────

api.get('/api/admin/checklist', async (req) => {
  await authenticateAdmin(req);
  return { current: VERSION, versions: await checklist() };
});

/** Record Pass or Fail for a line, by a person ('person') or Claude ('claude'). result null clears it. */
export async function markLine({ version, line, result, note = '', checker, by }) {
  const v = checklistLines().find((x) => x.version === String(version));
  if (!v) throw new HttpError(404, `Version ${version} has no "Try it" lines`);
  let found;
  if (Number.isInteger(line)) found = v.lines[line - 1];
  else found = v.lines.find((l) => l.key === line || l.text === String(line ?? '').trim());
  if (!found) throw new HttpError(404, `That line isn't in the "Try it" list for ${version}`);
  if (result === null) {
    await query('DELETE FROM checklist_marks WHERE version=$1 AND line_key=$2 AND checker=$3', [v.version, found.key, checker]);
    if (checker === 'person') await queueEvent('checklist.marked', { line: found.key, version: v.version, text: found.text, result: null, by });
    return { version: v.version, key: found.key, text: found.text, result: null };
  }
  if (!['pass', 'fail'].includes(result)) throw new HttpError(400, 'result must be pass or fail');
  await query(
    `INSERT INTO checklist_marks (version, line_key, checker, line, result, note, marked_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (version, line_key, checker) DO UPDATE SET result=EXCLUDED.result, note=EXCLUDED.note, marked_by=EXCLUDED.marked_by, marked_at=now(), line=EXCLUDED.line`,
    [v.version, found.key, checker, found.text, result, String(note ?? '').trim().slice(0, 1000), by]);
  if (checker === 'person') await queueEvent('checklist.marked', { line: found.key, version: v.version, text: found.text, result, by });
  return { version: v.version, key: found.key, text: found.text, result };
}

api.put('/api/admin/checklist', async (req) => {
  const me = await authenticateAdmin(req);
  const b = req.body;
  const out = await markLine({ version: b.version, line: b.key, result: b.result ?? null, note: b.note, checker: 'person', by: me.username });
  await audit(me, 'checklist.mark', { target: `${out.version}: ${out.text.slice(0, 150)}`, detail: { result: out.result }, ip: req.ip });
  return out;
});

// ───────────────────────── Changelog (everyone) ─────────────────────────

api.get('/api/changelog', async (req) => {
  await authenticate(req);
  // "Try it" lines are the admins' checklist, not news.
  return {
    current: VERSION,
    versions: changelog().map((v) => ({ ...v, sections: v.sections.filter((s) => !/^try it$/i.test(s.title)) })).filter((v) => v.sections.length),
  };
});

export { JOBS, lineKey, FIELDS };
