// The error log: problems on the server, in background jobs and in the app on people's devices.
import crypto from 'node:crypto';
import { query } from './db.js';
import { raiseAlert } from './alerts.js';
import { queueEvent } from './outbox.js';

const clip = (v, max) => String(v ?? '').slice(0, max);

/**
 * Record a problem. Repeats of the same one (same source, message and place in the code) are counted
 * on one row, and bring it back if it had been marked resolved. Never throws.
 */
export async function logError(source, error, context = {}) {
  try {
    const message = clip(error?.message ?? error, 500) || 'Unknown error';
    const stack = clip(error?.stack, 4000);
    const where = stack.split('\n').find((l) => /^\s*at /.test(l)) || '';
    const fingerprint = crypto.createHash('sha256').update(`${source}\n${message}\n${where.trim()}`).digest('hex');
    const { rows: [e] } = await query(
      `WITH before AS (SELECT resolved_at FROM error_log WHERE fingerprint = $1)
       INSERT INTO error_log (fingerprint, source, message, stack, context) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (fingerprint) DO UPDATE SET count = error_log.count + 1, last_at = now(), resolved_at = NULL,
         stack = EXCLUDED.stack, context = EXCLUDED.context
       RETURNING id, count, (SELECT resolved_at FROM before) AS was_resolved`,
      [fingerprint, source, message, stack, JSON.stringify(context)]);
    // An alert the first time, and when one that was resolved comes back.
    if (e.count === 1 || e.was_resolved) {
      await queueEvent(e.was_resolved ? 'error.reopened' : 'error.new', { id: String(e.id), source, message, count: e.count });
      const where = { server: 'on the server', app: 'in the app on a device', job: 'in a background job' }[source] || source;
      await raiseAlert({
        key: `error:${e.id}`, level: source === 'app' ? 'warn' : 'error', page: 'errors',
        title: `${e.was_resolved ? 'An error came back' : 'New error'} ${where}`,
        detail: [message, context.job, context.path, context.user].filter(Boolean).join(' · '),
      });
    }
  } catch (e) {
    console.error('Could not write to the error log:', e.message);
  }
}
