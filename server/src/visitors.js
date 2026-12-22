// Page visits and page speed as daily totals (client/public/speed.js measures them). No cookie, address, account or exact
// measurement is kept: each report only adds one to a few counts in usage_counts, named visit:… and speed:….
import { query } from './db.js';
import { api } from './api.js';
import { HttpError } from './http.js';
import { authenticateAdmin } from './auth.js';
import { limitAttempts } from './ratelimit.js';

export const PAGES = { landing: 'Welcome page', signup: 'Sign-up', help: 'Help and contact', info: 'Legal and status pages', app: 'The app' };
const DEVICES = ['phone', 'computer'];
export const SPEED_DAYS = 90;
export const VISIT_DAYS = 400;

// Upper edge of each range, one open-ended range after them. The "good" and "poor" limits are edges, so a rating is exact.
const EDGES = {
  lcp: [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 5000, 6000, 8000, 12000],
  cls: [0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.25, 0.35, 0.5, 1],
  inp: [50, 100, 150, 200, 300, 400, 500, 750, 1000, 2000],
};
export const GOOD = { lcp: 2500, cls: 0.1, inp: 200 };
const POOR = { lcp: 4000, cls: 0.25, inp: 500 };

/** The counts one report adds to, or null when it isn't a report. */
export function countsFor(body) {
  const { page, device } = body || {};
  if (!Object.hasOwn(PAGES, page) || !DEVICES.includes(device)) return null;
  if (body.opened === true) return [`visit:${page}:${device}`, ...(body.outside === true ? [`visit-from-outside:${page}:${device}`] : [])];
  const names = [];
  for (const [metric, edges] of Object.entries(EDGES)) {
    const v = body[metric];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) continue;
    const i = edges.findIndex((edge) => v <= edge);
    names.push(`speed:${page}:${device}:${metric}:${i < 0 ? edges.length : i}`);
  }
  return names.length ? names : null;
}

/** What three visitors in four were at or under, worked out within its range. counts[i] = page loads in range i. */
export function summarise(metric, counts) {
  const edges = EDGES[metric];
  const n = Array.from({ length: edges.length + 1 }, (_, i) => counts[i] || 0);
  const loads = n.reduce((a, b) => a + b, 0);
  if (!loads) return null;
  let i = 0, before = 0;
  while (before + n[i] < loads * 0.75) before += n[i++];
  const low = i ? edges[i - 1] : 0;
  // The last range has no upper edge, so it gives its lower one rather than an invented number.
  const p75 = i === edges.length ? low : low + ((loads * 0.75 - before) / n[i]) * (edges[i] - low);
  return {
    loads, p75: metric === 'cls' ? Math.round(p75 * 1000) / 1000 : Math.round(p75),
    rating: p75 <= GOOD[metric] ? 'good' : p75 > POOR[metric] ? 'poor' : 'needs improvement',
  };
}

export async function visitors(days) {
  const { rows } = await query(
    `SELECT name, sum(count)::int AS n FROM usage_counts
      WHERE (name LIKE 'visit%' OR name LIKE 'speed:%') AND day > (now() AT TIME ZONE 'UTC')::date - $1::int GROUP BY name`, [days]);
  const n = Object.fromEntries(rows.map((r) => [r.name, r.n]));
  const pages = [];
  for (const page of Object.keys(PAGES)) for (const device of DEVICES) {
    const row = { page, title: PAGES[page], device, visits: n[`visit:${page}:${device}`] || 0, fromOutside: n[`visit-from-outside:${page}:${device}`] || 0 };
    for (const [metric, edges] of Object.entries(EDGES)) {
      row[metric] = summarise(metric, Array.from({ length: edges.length + 1 }, (_, i) => n[`speed:${page}:${device}:${metric}:${i}`] || 0));
    }
    if (row.visits || row.lcp) pages.push(row);
  }
  return { days, pages, goodAtOrUnder: GOOD };
}

export const tidyVisitors = () => query(
  `DELETE FROM usage_counts WHERE (name LIKE 'speed:%' AND day < now() - make_interval(days => $1)) OR (name LIKE 'visit%' AND day < now() - make_interval(days => $2))`, [SPEED_DAYS, VISIT_DAYS]);

api.post('/api/public/visit', async (req) => {
  const names = countsFor(req.body);
  if (!names) throw new HttpError(400, "That isn't a page report");
  await limitAttempts(`visit:${req.ip}`, { windowMs: 10 * 60 * 1000, limit: 240 });
  await query(`INSERT INTO usage_counts (day, name, count) SELECT (now() AT TIME ZONE 'UTC')::date, name, 1 FROM unnest($1::text[]) AS t(name)
    ON CONFLICT (day, name) DO UPDATE SET count = usage_counts.count + 1`, [names]);
  return { ok: true };
});

api.get('/api/admin/visitors', async (req) => {
  await authenticateAdmin(req);
  return visitors(28);
});
