// Paid plans (knowledge-bank HUB_INTEGRATION.md, "Paid plans"): what Mileage Tracker can limit, where the plans are kept, and
// whose plan counts. The Network Manager sells the plans and says who has which; while they're off there, nobody has a limit.
// appplans.js is the bank's clients/app-plans.ts, compiled: change it there.
import { query } from './db.js';
import { AppPlans } from './appplans.js';

export const plans = new AppPlans([
  { key: 'journeys_month', name: 'Journeys a month', help: 'Journeys dated in the same calendar month' },
  { key: 'vehicles', name: 'Vehicles', help: 'Vehicles in use, not removed ones' },
], {
  read: async () => (await query("SELECT value FROM meta WHERE key='plans'")).rows[0]?.value,
  write: (value) => query("INSERT INTO meta (key, value) VALUES ('plans', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [value]),
  person: async (sub) => (await query('SELECT plan, until_at AS until, sent_at AS at FROM plan_people WHERE tavvi_sub=$1', [sub])).rows[0],
  savePerson: (sub, p) => query(
    `INSERT INTO plan_people (tavvi_sub, plan, until_at, sent_at) VALUES ($1,$2,$3,$4)
     ON CONFLICT (tavvi_sub) DO UPDATE SET plan=EXCLUDED.plan, until_at=EXCLUDED.until_at, sent_at=EXCLUDED.sent_at`,
    [sub, p.plan, p.until, p.at]),
});

/** What someone's plan includes, or null when nothing is limited for them. */
export const standingOf = (user) => plans.standing({ sub: user.tavvi_sub, admin: user.is_admin });

const USED = {
  journeys_month: "SELECT count(*)::int AS n FROM trips WHERE user_id=$1 AND NOT deleted AND to_char(trip_date, 'YYYY-MM') = $2",
  vehicles: "SELECT count(*)::int AS n FROM vehicles WHERE user_id=$1 AND NOT deleted AND $2 <> ''",
};
const TABLE = { journeys_month: 'trips', vehicles: 'vehicles' };

/**
 * Whether a row a device sent is one more than the plan includes. Journeys count by the month they're dated in. Changing or
 * removing one that's already here is always allowed. `c` is the sync's own connection, so the rows before it count.
 */
export async function overPlan(c, standing, key, userId, row) {
  const max = standing?.limits.find((l) => l.key === key)?.max ?? null;
  if (max === null || row.deleted) return false;
  const { rows: here } = await c.query(`SELECT 1 FROM ${TABLE[key]} WHERE id=$1 AND NOT deleted`, [row.id]);
  if (here[0]) return false;
  const { rows: [{ n }] } = await c.query(USED[key], [userId, (row.tripDate || 'now').slice(0, 7)]);
  return n >= max;
}
