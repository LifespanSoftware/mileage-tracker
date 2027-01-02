// Background jobs: the daily backup and the tidy-ups. Each run is recorded in job_runs, so an admin can
// see when a job last ran, how it went and when it runs next (Settings, Scheduled jobs), and run it now.
import { query } from './db.js';
import { HttpError } from './http.js';
import { logError } from './errors.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { runBackup, backupSchedule, nextBackupAt, warnAboutBackupTime, exclusive, BACKUP_DIR } from './backup.js';
import { netdb } from './networkdb.js';
import { onSettingsChange, unreadableSecrets, keySource } from './settings.js';
import { raiseAlert } from './alerts.js';
import { updateStatus, checkForUpdate } from './updates.js';
import { SESSION_DAYS } from './auth.js';
import { smtpConfigured } from './mail.js';
import { checkEmailAuth } from './emailauth.js';
import { queueEvent, queueOnce, sendOutbox, outboxState } from './outbox.js';
import { appKey } from './tavviapi.js';
import { tidyUsage } from './usage.js';
import { tidyVisitors } from './visitors.js';
import { uploadPictures } from './pictures.js';
import { runFeatureChecks } from './feature-checks.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const KEEP_RUNS = 50;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const gb = (b) => `${(b / 1024 ** 3).toFixed(1)} GB`;

/** The hourly health check: raises an alert for each problem it finds. Returns what it found. */
async function healthCheck() {
  const found = [];
  try {
    const s = await fsp.statfs(fs.existsSync(BACKUP_DIR) ? BACKUP_DIR : '/');
    const free = s.bavail * s.bsize;
    const total = s.blocks * s.bsize;
    if (total && (free < 1024 ** 3 || free / total < 0.1)) {
      found.push('disk nearly full');
      await raiseAlert({ key: 'disk', level: free < 256 * 1024 ** 2 ? 'error' : 'warn', title: 'Disk nearly full', detail: `${gb(free)} free of ${gb(total)} where backups are kept.`, page: 'status' });
    }
  } catch { /* no disk figures on this system */ }
  if (backupSchedule() !== 'off' && !netdb.onNetwork()) {
    const { rows: [b] } = await query("SELECT max(created_at) AS last FROM backups WHERE status='ok'");
    if (!b.last || Date.now() - new Date(b.last) > 36 * HOUR) {
      found.push('backup overdue');
      await raiseAlert({ key: 'backup-overdue', level: 'warn', title: b.last ? 'No backup for over a day' : 'No backup has been made yet', detail: 'Check Scheduled jobs and the error log, or run one from Backups.', page: 'backups' });
    }
  }
  const unreadable = unreadableSecrets();
  if (unreadable.length) {
    found.push('unreadable keys');
    await raiseAlert({ key: 'unreadable-secrets', level: 'error', title: "Saved keys can't be read", detail: `${unreadable.join(', ')}: ${keySource()} has changed. Enter them again on Site settings.`, page: 'site-settings' });
  }
  if (smtpConfigured() && process.env.EMAIL_AUTH_CHECK !== 'off') {
    const ea = await checkEmailAuth().catch(() => null);
    const bad = ea?.checks?.filter((c) => !c.ok && c.name !== 'DMARC policy') || [];
    if (bad.length) {
      found.push(`email authentication: ${bad.map((c) => c.name).join(', ')} missing`);
      await raiseAlert({ key: 'email-auth', level: 'warn', title: 'Email may land in spam', detail: `${bad.map((c) => `${c.name}: ${c.detail}`).join(' ')}`, page: 'site-settings' });
    }
  }
  if ((await outboxState()).waited_minutes >= 60) found.push('events waiting for the Network Manager');
  const u = await updateStatus();
  if (u.available) await queueOnce('update.available', u.latest.version, { version: u.latest.version, running: u.current?.version || null });
  if (u.present && u.lastUpdate?.at) {
    await queueOnce(u.lastUpdate.ok ? 'update.finished' : 'update.failed', u.lastUpdate.at, { version: u.lastUpdate.to, from: u.lastUpdate.from, message: u.lastUpdate.message });
  }
  if (u.present && u.available) {
    found.push(`version ${u.latest.version} available`);
    await raiseAlert({ key: `update:${u.latest.version}`, level: 'info', title: `Version ${u.latest.version} is available`, detail: u.mode === 'auto' && !u.held ? `It installs itself at a safe moment from ${u.window?.from || u.time}, or update now from the Status page.` : 'Update from the Status page, or let it install itself (Status, Updates, Change).', page: 'status' });
  }
  if (!u.present) {
    await checkForUpdate();
    const m = await updateStatus();
    if (m.available) {
      found.push(`version ${m.latest.version} available`);
      await raiseAlert({ key: `update:${m.latest.version}`, level: 'info', title: `Version ${m.latest.version} is available`, detail: m.howTo, page: 'status' });
    }
  }
  if (u.present && u.lastUpdate?.at && !u.lastUpdate.ok) {
    await raiseAlert({ key: `update-failed:${u.lastUpdate.at}`, level: 'error', title: 'An update failed', detail: u.lastUpdate.message, page: 'status' });
  }
  return found.length ? `Found: ${found.join(', ')}` : 'All fine';
}

export const JOBS = [
  {
    id: 'backup',
    name: 'Database backup',
    describe: 'Backs up the whole database to the places set for backups, then deletes the oldest beyond the number to keep.',
    schedule: () => backupSchedule(),
    nextAfter: (now) => nextBackupAt(now),
    async run(by) {
      return exclusive(async () => {
        const results = await runBackup({ createdBy: by === 'schedule' ? 'schedule' : by });
        const failed = results.filter((r) => r.status !== 'ok');
        if (failed.length) throw new Error(failed.map((f) => `Backup to ${f.target} failed: ${f.error}`).join('; '));
        return `${results[0].filename} saved to ${results.map((r) => r.target).join(' and ')}`;
      });
    },
  },
  {
    id: 'health-check',
    name: 'Health check',
    describe: 'Every hour, looks for a nearly full disk, an overdue backup and saved keys that can\'t be read, and raises an alert for each.',
    schedule: () => 'hourly',
    nextAfter: (now) => new Date(now.getTime() + HOUR),
    run: () => healthCheck(),
  },
  {
    id: 'claim-reminder',
    name: 'Monthly claim reminders',
    describe: 'In the first days of each month, emails the people who switched on the reminder (and logged journeys last month) once. Also deletes sign-ups that never confirmed their email address after a week.',
    schedule: () => 'daily',
    nextAfter: (now) => new Date(now.getTime() + DAY),
    async run() {
      const { sendReminders, tidyUnconfirmed } = await import('./signup.js');
      const now = new Date();
      const reminded = now.getUTCDate() <= 3 ? await sendReminders(now) : 'Not the start of the month';
      const gone = await tidyUnconfirmed();
      return `${reminded}${gone ? `; ${plural(gone, 'unconfirmed sign-up')} deleted` : ''}`;
    },
  },
  {
    id: 'receipt-tidy',
    name: 'Tidy receipt photos',
    describe: 'Deletes receipt photos no fuel entry uses any more, a week after they were uploaded (in case a phone is still syncing).',
    schedule: () => 'daily',
    nextAfter: (now) => new Date(now.getTime() + DAY),
    async run() {
      const { rowCount } = await query(`
        DELETE FROM receipt_files r WHERE r.created_at < now() - interval '7 days'
          AND NOT EXISTS (SELECT 1 FROM fuel_purchases f WHERE NOT f.deleted AND f.receipt_ids ? r.id::text)`);
      return rowCount ? `${plural(rowCount, 'unused photo')} deleted` : 'Nothing to delete';
    },
  },
  {
    id: 'security-tidy',
    name: 'Tidy old sign-in records',
    describe: 'Deletes expired reset links, finished attempt limits, signed-out devices, old Claude connector sign-ins, errors not seen for 90 days and activity older than two years.',
    schedule: () => 'daily',
    nextAfter: (now) => new Date(now.getTime() + DAY),
    async run() {
      const { rows: [r] } = await query(`
        WITH a AS (DELETE FROM password_resets WHERE expires_at < now() RETURNING 1),
             b AS (DELETE FROM rate_limits WHERE window_start < now() - interval '1 day' RETURNING 1),
             c AS (DELETE FROM oauth_codes WHERE expires_at < now() RETURNING 1),
             d AS (DELETE FROM oauth_tokens WHERE refresh_expires < now() RETURNING 1),
             e AS (DELETE FROM oauth_clients cl WHERE cl.created_at < now() - interval '1 day'
                     AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.client_id = cl.id) RETURNING 1),
             f AS (DELETE FROM error_log WHERE last_at < now() - interval '90 days' RETURNING 1),
             g AS (DELETE FROM audit_log WHERE at < now() - interval '2 years' RETURNING 1),
             h AS (DELETE FROM sessions s WHERE s.last_seen_at < now() - make_interval(days => $1)
                     OR s.revoked_at < now() - interval '1 day'
                     OR s.token_version < (SELECT u.token_version FROM users u WHERE u.id = s.user_id)
                     OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.user_id) RETURNING 1)
        SELECT (SELECT count(*) FROM a) + (SELECT count(*) FROM b) + (SELECT count(*) FROM c) + (SELECT count(*) FROM d)
             + (SELECT count(*) FROM e) + (SELECT count(*) FROM h) AS sign_in,
             (SELECT count(*) FROM f)::int AS errors, (SELECT count(*) FROM g)::int AS activity`, [SESSION_DAYS]);
      await tidyUsage();
      await tidyVisitors();
      await query('DELETE FROM tavvi_seen_tokens WHERE expires_at < now()');
      await query('DELETE FROM tavvi_handoffs WHERE expires_at < now()');
      const parts = [];
      if (Number(r.sign_in)) parts.push(plural(Number(r.sign_in), 'expired sign-in record'));
      if (r.errors) parts.push(plural(r.errors, 'old error'));
      if (r.activity) parts.push(plural(r.activity, 'old activity entry').replace('entrys', 'entries'));
      return parts.length ? `Deleted ${parts.join(', ')}` : 'Nothing to delete';
    },
  },
];

/** Runs every minute, so it only shows on Scheduled jobs: no log line for each run. */
JOBS.push({
  id: 'network-events',
  name: 'Send events to the Network Manager',
  describe: 'Every minute, sends new messages, errors, backups and other events to the Network Manager at Tavvi.app, and tries again what it has not confirmed. Does nothing until the app key is set on Site settings.',
  schedule: () => (appKey() ? 'every minute' : 'off'),
  nextAfter: (now) => (appKey() ? new Date(now.getTime() + 60 * 1000) : null),
  quiet: true,
  run: async () => (appKey() ? sendOutbox() : 'The app key is not set'),
});

JOBS.push({
  id: 'pictures',
  name: 'Upload pictures to cdn.tavvi.app',
  describe: "Once a day, puts the welcome page's pictures and the logo in the network's media library if they are new. Does nothing until the app key is set on Site settings.",
  schedule: () => (appKey() ? 'daily' : 'off'),
  nextAfter: (now) => (appKey() ? new Date(now.getTime() + DAY) : null),
  run: () => uploadPictures(),
});

// The checks run every night, and a minute after the app starts (that's when a new version arrives).
const CHECKS_HOUR = 4;
const afterStart = () => Number(process.env.CHECKS_AFTER_START_SECONDS || 60) * 1000;
JOBS.push({
  id: 'feature-checks',
  name: 'Check the features',
  describe: 'Every night and after an update, tries each feature as a made-up person who is deleted again, and says which have stopped working. The results are in the Network Manager under Checks.',
  schedule: () => `daily at 0${CHECKS_HOUR}:00`,
  atStart: false,
  nextAfter: (now) => {
    if (!checksPlanned) { checksPlanned = true; return new Date(now.getTime() + afterStart()); }
    const at = new Date(now);
    at.setHours(CHECKS_HOUR, 0, 0, 0);
    if (at <= now) at.setDate(at.getDate() + 1);
    return at;
  },
  async run() {
    const all = await runFeatureChecks();
    const failed = all.filter((c) => !c.ok);
    return `${all.length - failed.length} of ${all.length} features work${failed.length ? `. Not working: ${failed.map((c) => `${c.id} (${c.message})`).join('; ')}` : ''}`;
  },
});
let checksPlanned = false;

const running = new Set();
/** The names of the jobs running now. */
export const runningJobs = () => JOBS.filter((j) => running.has(j.id) && !j.quiet).map((j) => j.name);
const nextRun = new Map();
const timers = new Map();

export const findJob = (id) => {
  const job = JOBS.find((j) => j.id === id);
  if (!job) throw new HttpError(404, `There is no job called "${id}"`);
  return job;
};

/**
 * Run a job now and record the run. `trigger` is 'schedule', 'start' or the admin's username.
 * Failures are recorded and logged as errors, and the run is returned either way.
 */
export async function runJob(job, trigger) {
  if (running.has(job.id)) throw new HttpError(409, `${job.name} is already running`);
  running.add(job.id);
  const { rows: [run] } = await query('INSERT INTO job_runs (job, trigger) VALUES ($1,$2) RETURNING *', [job.id, trigger]);
  let status = 'ok';
  let result;
  try {
    result = String(await job.run(trigger) ?? '');
  } catch (e) {
    status = 'failed';
    result = e.message;
    if (!(e instanceof HttpError && e.status === 409)) {
      await logError('job', e, { job: job.name, trigger });
      if (job.id !== 'backup') await queueEvent('job.failed', { id: job.id, name: job.name, message: e.message });
    }
  } finally {
    running.delete(job.id);
  }
  const { rows: [done] } = await query(
    'UPDATE job_runs SET finished_at=now(), status=$2, result=$3 WHERE id=$1 RETURNING *', [run.id, status, result.slice(0, 2000)]);
  await query('DELETE FROM job_runs WHERE job=$1 AND id NOT IN (SELECT id FROM job_runs WHERE job=$1 ORDER BY id DESC LIMIT $2)', [job.id, KEEP_RUNS]);
  if (!job.quiet) console.log(`Job ${job.id} (${trigger}): ${status}${result ? ` - ${result}` : ''}`);
  return runOut(done);
}

const runOut = (r) => ({
  id: Number(r.id), trigger: r.trigger, startedAt: r.started_at, finishedAt: r.finished_at, status: r.status, result: r.result,
});

function plan(job) {
  clearTimeout(timers.get(job.id));
  const at = job.nextAfter(new Date());
  if (!at) { nextRun.delete(job.id); return; }
  nextRun.set(job.id, at);
  timers.set(job.id, setTimeout(async () => {
    await runJob(job, 'schedule').catch((e) => console.error(`Job ${job.id} could not start:`, e.message));
    plan(job);
  }, Math.max(1000, at - Date.now())));
}

// A new backup time on Site settings takes effect straight away.
let started = false;
onSettingsChange(() => { if (started) { plan(findJob('backup')); plan(findJob('network-events')); plan(findJob('pictures')); } });

/** Start the schedule. The tidy-ups also run once now; the backup waits for its time of day. */
export async function startJobs() {
  // Runs cut short by a restart never finished.
  await query("UPDATE job_runs SET status='failed', finished_at=now(), result='The server stopped while this was running' WHERE status='running'");
  warnAboutBackupTime();
  started = true;
  for (const job of JOBS) {
    if (job.id !== 'backup' && !job.quiet && job.atStart !== false) runJob(job, 'start').catch(() => {});
    plan(job);
  }
  console.log(`Scheduled backups: ${backupSchedule()} (${process.env.TZ || 'server time'})`);
}

/** Every job with its schedule, next and last runs, and the last few results. */
export async function listJobs() {
  const { rows } = await query(`
    SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY job ORDER BY id DESC) AS n FROM job_runs) x WHERE n <= 5 ORDER BY id DESC`);
  return JOBS.map((job) => {
    const runs = rows.filter((r) => r.job === job.id).map(runOut);
    return {
      id: job.id, name: job.name, describe: job.describe, schedule: job.schedule(),
      nextRunAt: nextRun.get(job.id) || null, running: running.has(job.id),
      lastRun: runs[0] || null, recentRuns: runs,
    };
  });
}
