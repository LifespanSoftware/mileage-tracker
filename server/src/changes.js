// Changes Claude can ask for through the connector. Each kind checks the request against the current
// state and writes the summary an admin reads; nothing is applied until an admin approves it in the app.
import { feedback } from './knowledgebank.js';
import { query } from './db.js';
import { HttpError } from './http.js';
import { audit } from './audit.js';
import { queueEvent } from './outbox.js';
import { runBackup, getKeep, setKeep, pruneBackups, MAX_KEEP, exclusive, defaultTargets } from './backup.js';

const MAX_PENDING = 20;
const bad = (message) => new HttpError(400, message);

async function findUser(username) {
  const { rows } = await query('SELECT * FROM users WHERE username=$1', [String(username ?? '').trim().toLowerCase()]);
  if (!rows[0]) throw bad(`There is no account called "${username}"`);
  return rows[0];
}

export const KINDS = {
  install_update: {
    async prepare() {
      const { updateStatus } = await import('./updates.js');
      const u = await updateStatus();
      if (!u.present) throw bad(`This server can't update itself. ${u.howTo}`);
      if (!u.available) throw bad(`There is no newer version to install (running ${u.current?.version || 'unknown'})`);
      return { params: { version: u.latest.version }, summary: `Update the app from ${u.current?.version || 'its current version'} to ${u.latest.version}. A database backup is taken first; it goes back by itself if the new version doesn't start` };
    },
    async apply(params, admin, ip) {
      const { requestUpdate } = await import('./updates.js');
      await requestUpdate('install', `${admin.username} (asked for by Claude)`);
      await audit(admin, 'update.install', { target: params.version, ip });
      return `Update to ${params.version} started; see the Status page for how it's going`;
    },
  },

  go_back_version: {
    async prepare({ version }) {
      const { updateStatus } = await import('./updates.js');
      const u = await updateStatus();
      if (!u.present) throw bad(`This server can't go back to another version by itself. ${u.howTo}`);
      const kept = u.versions || [];
      const v = kept.find((x) => x.version === String(version ?? '').trim().replace(/^v/, ''));
      if (!v) throw bad(`Version ${version} isn't kept on the server. Kept: ${kept.map((x) => x.version).join(', ') || 'none yet'}`);
      if (v.current) throw bad(`Version ${v.version} is already running`);
      if (!v.readsDatabase) throw bad(`Version ${v.version} can't read the database as it is now (a newer version changed it), so it can't be gone back to`);
      const running = kept.find((x) => x.current)?.version || u.current?.version || 'the current version';
      return {
        params: { version: v.version, tag: v.tag },
        summary: `Go back from ${running} to version ${v.version}. Only the app changes: journeys, fuel, receipts and settings stay as they are, after a database backup. Automatic updates are held until an admin resumes them`,
      };
    },
    async apply({ version, tag }, admin, ip) {
      const { requestUpdate } = await import('./updates.js');
      await requestUpdate('goback', `${admin.username} (asked for by Claude)`, tag);
      await audit(admin, 'update.goback', { target: version, ip });
      return `Going back to ${version} started; see the Status page for how it's going`;
    },
  },

  set_feature_flag: {
    async prepare({ feature: name, on }) {
      const { FEATURES, feature } = await import('./settings.js');
      const f = FEATURES[name];
      if (!f) throw bad(`feature must be one of ${Object.keys(FEATURES).join(', ')}`);
      if (typeof on !== 'boolean') throw bad('on must be true or false');
      if (feature(name) === on) throw bad(`${f.name} is already ${on ? 'on' : 'off'}`);
      return { params: { feature: name, on }, summary: `Switch ${on ? 'on' : 'off'} the feature "${f.name}"` };
    },
    async apply({ feature: name, on }, admin, ip) {
      const { setFeature } = await import('./admin.js');
      const f = await setFeature(name, on, admin, ip);
      return `${f.title} is now ${f.on ? 'on' : 'off'}`;
    },
  },

  set_maintenance: {
    async prepare({ on, message }) {
      const { maintenanceOn } = await import('./settings.js');
      if (typeof on !== 'boolean') throw bad('on must be true or false');
      const text = String(message ?? '').trim().slice(0, 300);
      if (maintenanceOn() === on && !(on && text)) throw bad(`Maintenance mode is already ${on ? 'on' : 'off'}`);
      return {
        params: { on, message: text },
        summary: on
          ? `Turn maintenance mode on: everyone but admins is cut off from the server until it is turned off${text ? `. They see: "${text}"` : ''}`
          : 'Turn maintenance mode off, so everyone can use the server again',
      };
    },
    async apply({ on, message }, admin, ip) {
      const { saveSettings } = await import('./settings.js');
      await saveSettings({ MAINTENANCE_MODE: on ? 'true' : 'false', ...(on && message ? { MAINTENANCE_MESSAGE: message } : {}) }, admin.username);
      await audit(admin, on ? 'maintenance.on' : 'maintenance.off', { ip });
      return `Maintenance mode is ${on ? 'on' : 'off'}`;
    },
  },

  run_job: {
    async prepare({ job }) {
      const { JOBS } = await import('./jobs.js');
      const j = JOBS.find((x) => x.id === job);
      if (!j) throw bad(`job must be one of ${JOBS.map((x) => x.id).join(', ')}`);
      return { params: { job: j.id }, summary: `Run the job "${j.name}" now. ${j.describe}` };
    },
    async apply({ job }, admin, ip) {
      const { findJob, runJob } = await import('./jobs.js');
      const j = findJob(job);
      const run = await runJob(j, `${admin.username} (asked for by Claude)`);
      await audit(admin, 'job.run', { target: j.name, detail: { status: run.status, result: run.result }, ip });
      if (run.status !== 'ok') throw new Error(run.result);
      return run.result || 'Done';
    },
  },

  run_backup: {
    async prepare() {
      return { params: {}, summary: `Run a backup now (to ${defaultTargets().join(' and ')})` };
    },
    async apply(params, admin, ip) {
      return exclusive(async () => {
        const results = await runBackup({ createdBy: `${admin.username} (asked for by Claude)` });
        await audit(admin, 'backup.create', { target: results[0]?.filename || '', detail: { results: results.map((r) => `${r.target}: ${r.status}`) }, ip });
        const failed = results.filter((r) => r.status !== 'ok');
        if (failed.length) throw new Error(failed.map((f) => `${f.target}: ${f.error}`).join('; '));
        return `Backup made: ${results[0].filename}`;
      });
    },
  },

  set_backups_to_keep: {
    async prepare({ keep }) {
      if (!Number.isInteger(keep) || keep < 1 || keep > MAX_KEEP) throw bad(`keep must be a whole number from 1 to ${MAX_KEEP}`);
      const now = await getKeep();
      if (keep === now) throw bad(`Backups to keep is already ${now}`);
      return {
        params: { keep },
        summary: `Keep the newest ${keep} backups in each place instead of ${now}${keep < now ? '. Older backups are deleted straight away and cannot be brought back' : ''}`,
      };
    },
    async apply({ keep }, admin, ip) {
      return exclusive(async () => {
        const before = await getKeep();
        await setKeep(keep);
        const removed = await pruneBackups();
        await audit(admin, 'backup.settings', { detail: { keep, before, removed }, ip });
        return `Now keeping ${keep}${removed ? `; ${removed} older backup${removed === 1 ? '' : 's'} deleted` : ''}`;
      });
    },
  },

  set_user_sign_in: {
    async prepare({ username, allowed }) {
      if (typeof allowed !== 'boolean') throw bad('allowed must be true or false');
      const u = await findUser(username);
      if (u.is_active === allowed) throw bad(`${u.username} ${allowed ? 'can already sign in' : 'is already blocked from signing in'}`);
      return {
        params: { username: u.username, allowed },
        summary: allowed
          ? `Let ${u.username} sign in again`
          : `Block ${u.username} from signing in and sign them out everywhere. Their journeys and other records are kept`,
      };
    },
    async apply({ username, allowed }, admin, ip) {
      const u = await findUser(username);
      if (u.is_active === allowed) return 'Nothing to change: that was already the case';
      if (!allowed) {
        if (u.id === admin.id) throw new Error("You can't block your own account");
        const { rows } = await query('SELECT count(*)::int AS n FROM users WHERE is_admin AND is_active AND id <> $1', [u.id]);
        if (u.is_admin && rows[0].n === 0) throw new Error('There must always be at least one active admin');
      }
      await query('UPDATE users SET is_active=$1, token_version=token_version+$2, updated_at=now() WHERE id=$3', [allowed, allowed ? 0 : 1, u.id]);
      await audit(admin, 'user.update', { target: u.username, detail: { changes: [allowed ? 'sign-in allowed' : 'sign-in blocked'] }, ip });
      return allowed ? `${u.username} can sign in` : `${u.username} is blocked and signed out`;
    },
  },

  resolve_error: {
    async prepare({ error_id: id }) {
      const { rows } = await query('SELECT id, message, resolved_at FROM error_log WHERE id=$1', [Number(id) || 0]);
      if (!rows[0]) throw bad(`There is no error with id ${id}`);
      if (rows[0].resolved_at) throw bad('That error is already marked resolved');
      return { params: { error_id: Number(rows[0].id) }, summary: `Mark error ${rows[0].id} as resolved: "${rows[0].message.slice(0, 160)}". It comes back if it happens again` };
    },
    async apply({ error_id: id }) {
      const { rowCount } = await query('UPDATE error_log SET resolved_at=now() WHERE id=$1 AND resolved_at IS NULL', [id]);
      if (rowCount) await queueEvent('error.resolved', { id: String(id) });
      return 'Marked resolved';
    },
  },
};

/** Record a request from the connector. Returns the stored row. */
export async function requestChange(kind, input, reason, requestedBy) {
  const { rows: [{ n }] } = await query("SELECT count(*)::int AS n FROM change_requests WHERE status='pending'");
  if (n >= MAX_PENDING) throw bad(`There are already ${MAX_PENDING} requests waiting for an admin. Wait for those to be decided.`);
  const { params, summary } = await KINDS[kind].prepare(input || {});
  const { rows } = await query(
    `INSERT INTO change_requests (kind, params, summary, reason, requested_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [kind, JSON.stringify(params), summary, String(reason ?? '').slice(0, 1000), requestedBy]);
  await audit({ username: requestedBy }, 'change.request', { target: summary });
  await queueEvent('approval.waiting', { id: String(rows[0].id), kind: 'claude_change', change: kind, summary, reason: rows[0].reason });
  return rows[0];
}

/** An admin's decision. Approving applies exactly the stored parameters; the outcome is kept on the request. */
export async function decideChange(id, approve, admin, ip) {
  // Claiming the row first means two admins (or two taps) can't apply the same request twice.
  const { rows } = await query(
    `UPDATE change_requests SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1 AND status='pending' RETURNING *`,
    [Number(id) || 0, approve ? 'applying' : 'rejected', admin.username]);
  const request = rows[0];
  if (!request) throw new HttpError(404, 'That request has already been decided');
  // Teach the Knowledge Bank what the owner says yes and no to.
  feedback(`Claude asked Mileage Tracker to: ${request.summary}${request.reason ? `. Its reason: ${request.reason}` : ''}`, approve, { topic: 'claude requests' });
  if (!approve) {
    await audit(admin, 'change.reject', { target: request.summary, ip });
    await queueEvent('approval.decided', { id: String(request.id), kind: 'claude_change', summary: request.summary, status: 'rejected', by: admin.username });
    return { ...request };
  }
  let status = 'applied';
  let result;
  try {
    result = await KINDS[request.kind].apply(request.params, admin, ip);
  } catch (e) {
    status = 'failed';
    result = e.message;
  }
  await query('UPDATE change_requests SET status=$2, result=$3 WHERE id=$1', [request.id, status, result]);
  await audit(admin, 'change.approve', { target: request.summary, detail: { outcome: status, result }, ip });
  await queueEvent('approval.decided', { id: String(request.id), kind: 'claude_change', summary: request.summary, status, result, by: admin.username });
  return { ...request, status, result };
}

export const changeOut = (r) => ({
  id: Number(r.id), kind: r.kind, summary: r.summary, reason: r.reason, status: r.status, result: r.result,
  requestedBy: r.requested_by, requestedAt: r.requested_at, decidedBy: r.decided_by, decidedAt: r.decided_at,
});
