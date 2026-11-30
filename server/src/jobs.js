// Background jobs: the daily backup and the tidy-ups. Each run is recorded in job_runs, so an admin can
// see when a job last ran, how it went and when it runs next (Settings, Scheduled jobs), and run it now.
import { query } from './db.js';
import { HttpError } from './http.js';
import { logError } from './errors.js';
import { runBackup, backupSchedule, nextBackupAt, warnAboutBackupTime, exclusive } from './backup.js';
import { onSettingsChange } from './settings.js';
import { SESSION_DAYS } from './auth.js';

const DAY = 24 * 3600 * 1000;
const KEEP_RUNS = 50;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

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
      const parts = [];
      if (Number(r.sign_in)) parts.push(plural(Number(r.sign_in), 'expired sign-in record'));
      if (r.errors) parts.push(plural(r.errors, 'old error'));
      if (r.activity) parts.push(plural(r.activity, 'old activity entry').replace('entrys', 'entries'));
      return parts.length ? `Deleted ${parts.join(', ')}` : 'Nothing to delete';
    },
  },
];

const running = new Set();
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
    if (!(e instanceof HttpError && e.status === 409)) await logError('job', e, { job: job.name, trigger });
  } finally {
    running.delete(job.id);
  }
  const { rows: [done] } = await query(
    'UPDATE job_runs SET finished_at=now(), status=$2, result=$3 WHERE id=$1 RETURNING *', [run.id, status, result.slice(0, 2000)]);
  await query('DELETE FROM job_runs WHERE job=$1 AND id NOT IN (SELECT id FROM job_runs WHERE job=$1 ORDER BY id DESC LIMIT $2)', [job.id, KEEP_RUNS]);
  console.log(`Job ${job.id} (${trigger}): ${status}${result ? ` - ${result}` : ''}`);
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
onSettingsChange(() => { if (started) plan(findJob('backup')); });

/** Start the schedule. The tidy-ups also run once now; the backup waits for its time of day. */
export async function startJobs() {
  // Runs cut short by a restart never finished.
  await query("UPDATE job_runs SET status='failed', finished_at=now(), result='The server stopped while this was running' WHERE status='running'");
  warnAboutBackupTime();
  started = true;
  for (const job of JOBS) {
    if (job.id !== 'backup') runJob(job, 'start').catch(() => {});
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
