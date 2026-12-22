// Events for the Network Manager (HUB_INTEGRATION.md section 3). Each change saves an event first; the every-minute job
// sends what is waiting to {TAVVI_API_URL}/v1/hub/events, and only the ids the bank says it received count as sent.
// Retries come at 1, 5 and 15 minutes, then every 30, for as long as it takes. The bank ignores an id it has seen.
// Nothing is queued until the app has an app key.
import { query } from './db.js';
import { appKey, clientId, tavviApi } from './tavviapi.js';

const RETRY_MINUTES = [1, 5, 15, 30];
const BATCH = 500;
const KEEP_DAYS = 30;

const eventOut = (r) => ({ id: r.id, type: r.type, at: new Date(r.at).toISOString(), data: r.data });

/** Save an event to send. Never throws: a change is never undone because its event couldn't be saved. */
export async function queueEvent(type, data = {}) {
  if (!appKey()) return null;
  try {
    const { rows } = await query('INSERT INTO hub_outbox (type, data) VALUES ($1,$2) RETURNING id', [type, JSON.stringify(data)]);
    return rows[0].id;
  } catch (e) {
    console.error('Could not queue an event for the Network Manager:', type, e.message);
    return null;
  }
}

/** Queue an event only the first time `key` is seen for its type (a new version, how an update went). */
export async function queueOnce(type, key, data) {
  if (!appKey()) return null;
  const { rowCount } = await query(
    `INSERT INTO meta (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value WHERE meta.value <> EXCLUDED.value`,
    [`hub_once:${type}`, String(key)]);
  return rowCount ? queueEvent(type, data) : null;
}

/** Send what is waiting. The bank being down isn't an error here: Status says so once an event has waited an hour. */
export async function sendOutbox() {
  await query(`DELETE FROM hub_outbox WHERE sent_at IS NOT NULL AND at < now() - make_interval(days => $1)`, [KEEP_DAYS]);
  const { rows: waiting } = await query('SELECT * FROM hub_outbox WHERE sent_at IS NULL AND next_try_at <= now() ORDER BY seq LIMIT $1', [BATCH]);
  if (!waiting.length) return 'Nothing waiting';
  let received = [];
  let error = '';
  try {
    const r = await tavviApi('/hub/events', { body: { app: clientId(), events: waiting.map(eventOut) }, timeoutMs: 15000 });
    received = Array.isArray(r?.received) ? r.received.map(String) : [];
  } catch (e) { error = e.message; }
  const got = new Set(received);
  if (got.size) await query("UPDATE hub_outbox SET sent_at=now(), last_error='' WHERE id = ANY($1::uuid[])", [waiting.filter((e) => got.has(e.id)).map((e) => e.id)]);
  const left = waiting.filter((e) => !got.has(e.id));
  for (const e of left) {
    await query('UPDATE hub_outbox SET attempts=attempts+1, next_try_at=now() + make_interval(mins => $2), last_error=$3 WHERE seq=$1',
      [e.seq, RETRY_MINUTES[Math.min(e.attempts, RETRY_MINUTES.length - 1)], (error || "Not in the bank's received list").slice(0, 500)]);
  }
  const sent = waiting.length - left.length;
  return left.length ? `Sent ${sent}, ${left.length} will be tried again${error ? `: ${error}` : ''}` : `Sent ${sent}`;
}

/** Events after the cursor, oldest first, for the bank's catch-up (GET /api/hub/changes). */
export async function changesSince(since, limit) {
  const take = Math.min(500, Math.max(1, Number(limit) || 200));
  const { rows } = await query('SELECT * FROM hub_outbox WHERE seq > $1 ORDER BY seq LIMIT $2', [Math.max(0, Math.floor(Number(since) || 0)), take]);
  return { items: rows.map(eventOut), next: rows.length ? String(rows.at(-1).seq) : since || null };
}

export async function outboxState() {
  const { rows: [r] } = await query(`SELECT count(*) FILTER (WHERE sent_at IS NULL)::int AS waiting, min(at) FILTER (WHERE sent_at IS NULL) AS oldest,
    max(sent_at) AS last_sent, (SELECT last_error FROM hub_outbox WHERE sent_at IS NULL ORDER BY seq LIMIT 1) AS last_error FROM hub_outbox`);
  return {
    waiting: r.waiting, oldest_at: r.oldest, waited_minutes: r.oldest ? Math.floor((Date.now() - new Date(r.oldest)) / 60000) : 0,
    last_sent_at: r.last_sent, last_error: r.last_error || null,
  };
}
