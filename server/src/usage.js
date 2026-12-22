// Daily totals for the Network Manager's statistics (GET /api/hub/stats): counts only, never who did what.
import { query } from './db.js';

/** Count something that happened today. Never throws and never holds a request up. */
export function count(name, n = 1) {
  if (n > 0) query(`INSERT INTO usage_counts (day, name, count) VALUES ((now() AT TIME ZONE 'UTC')::date, $1, $2)
    ON CONFLICT (day, name) DO UPDATE SET count = usage_counts.count + EXCLUDED.count`, [name, n]).catch(() => {});
}
/** This person used the app today. */
export function active(userId) {
  query(`INSERT INTO active_days (day, user_id) VALUES ((now() AT TIME ZONE 'UTC')::date, $1) ON CONFLICT DO NOTHING`, [userId]).catch(() => {});
}

const ACTIONS = ['journeys_added', 'fuel_added', 'reports_archived'];
export async function statsFor(day) {
  const { rows: [r] } = await query(
    `SELECT (SELECT count(*)::int FROM active_days WHERE day = $1::date) AS day,
       (SELECT count(DISTINCT user_id)::int FROM active_days WHERE day > $1::date - 7 AND day <= $1::date) AS week,
       (SELECT count(DISTINCT user_id)::int FROM active_days WHERE day > $1::date - 30 AND day <= $1::date) AS month,
       (SELECT count(*)::int FROM users WHERE (created_at AT TIME ZONE 'UTC')::date = $1::date) AS signups`, [day]);
  const { rows } = await query('SELECT name, count FROM usage_counts WHERE day = $1::date', [day]);
  const n = Object.fromEntries(rows.map((x) => [x.name, x.count]));
  return {
    day, active: { day: r.day, week: r.week, month: r.month }, signups: r.signups, signins: n.signins || 0,
    actions: Object.fromEntries(ACTIONS.map((a) => [a, n[a] || 0])),
  };
}
/** Who was active is only needed for the 30-day count. */
export const tidyUsage = () => query(`DELETE FROM active_days WHERE day < now() - interval '40 days'`);
