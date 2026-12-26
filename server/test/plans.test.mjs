// Paid plans (knowledge-bank HUB_INTEGRATION.md, "Paid plans"): the Network Manager says what each plan includes and who has
// which. A journey or vehicle over the plan stays on the device; nothing already here is taken away.
import pg from 'pg';
import { networkManager } from './network-manager.mjs';

const B = process.env.BASE;
let fails = 0;
const ok = (c, m, seen) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; if (seen !== undefined) console.log('     got', JSON.stringify(seen)); } };
async function call(method, p, body, token) {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
}
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const { hub, activity } = networkManager(B, process.env.TAVVI_APP_KEY);
const at = (n) => new Date(Date.UTC(2026, 11, 26, 12, 0, n)).toISOString();
const sendPlans = (state, n, testers = []) => hub('PUT', '/plans', {
  state, at: at(n), url: 'https://tavvi.test/plans/mileage', testers,
  plans: [{ key: 'free', name: 'Free', free: true, limits: { journeys_month: 2, vehicles: 1 } }, { key: 'pro', name: 'Pro', free: false, limits: { journeys_month: null, vehicles: 3 } }],
});
const now = () => new Date().toISOString();
const trip = (tripDate, more = {}) => ({ id: crypto.randomUUID(), tripDate, miles: 5, updatedAt: now(), ...more });
const vehicle = (name) => ({ id: crypto.randomUUID(), name, updatedAt: now() });

const admin = (await call('POST', '/api/auth/login', { username: 'admin', password: 'adminpass123' })).j.token;
await call('POST', '/api/users', { username: 'pat', password: 'patpass123', mustChangePassword: false }, admin);
const pat = (await call('POST', '/api/auth/login', { username: 'pat', password: 'patpass123' })).j.token;
await db.query("UPDATE users SET tavvi_sub='acct_pat' WHERE username='pat'");
await db.query("UPDATE users SET tavvi_sub='acct_admin' WHERE username='admin'");
const sync = async (body, token = pat) => (await call('POST', '/api/sync', { cursor: 0, ...body }, token)).j;

let r = await hub('GET', '/plans');
ok(r.s === 200 && r.j.state === 'off' && r.j.limits.map((l) => l.key).join() === 'journeys_month,vehicles', 'off to begin with, saying what can be limited', r);
const first = [trip('2026-12-01'), trip('2026-12-02'), trip('2026-12-03')];
let s = await sync({ trips: first, vehicles: [vehicle('Focus')] });
ok(s.rejected.length === 0 && s.plan === null && s.trips.length === 3, 'nobody is limited or shown a plan while plans are off', s);

ok((await sendPlans('on', 1)).s === 200, 'plans switched on');
ok((await activity()).some((a) => a.action === 'hub.plans' && a.target === 'on'), 'and it is in the activity log');
const over = trip('2026-12-04');
const van = vehicle('Van');
s = await sync({ trips: [over, trip('2026-11-04')], vehicles: [van] });
ok(s.rejected.length === 2 && s.rejected.every((x) => x.reason === 'plan') && [over.id, van.id].every((id) => s.rejected.some((x) => x.id === id)), 'a journey in a full month and a second vehicle are refused; another month has room', s.rejected);
ok(s.trips.length === 4 && s.plan.plan === 'Free' && s.plan.limits[0].max === 2, 'the journeys from before stay, and the device is told the plan', s.plan);
s = await sync({ trips: [{ ...first[0], miles: 9, updatedAt: now() }, { ...first[1], deleted: true, updatedAt: now() }] });
ok(s.rejected.length === 0 && s.trips.find((t) => t.id === first[0].id).miles === 9, 'one already here can be changed or removed', s.rejected);
s = await sync({ trips: [trip('2026-10-01'), trip('2026-10-02'), trip('2026-10-03')] });
ok(s.rejected.length === 1, 'several sent together stop at the limit', s.rejected);

const paid = (until, n, sub = 'acct_pat') => hub('PUT', `/plans/people/${sub}`, { plan: 'pro', until, at: at(n) });
ok((await paid('2099-01-01T00:00:00.000Z', 3)).s === 200, 'a paid plan');
s = await sync({ trips: [over], vehicles: [van] });
ok(s.rejected.length === 0 && s.plan.plan === 'Pro' && s.trips.some((t) => t.id === over.id), 'and what was refused is taken when it is sent again', s);
await paid('2026-01-01T00:00:00.000Z', 2);
ok((await sync({})).plan.plan === 'Pro', 'an older message that comes late changes nothing');
ok((await call('GET', '/api/me/export', null, pat)).j.plan.plan === 'Pro', 'the plan is in the download');
await paid('2026-01-01T00:00:00.000Z', 4);
s = await sync({ vehicles: [vehicle('Bike')] });
ok(s.plan.plan === 'Free' && s.rejected.length === 1 && s.vehicles.length === 2, 'when it ends they are on the free plan and keep what they have', s);
ok((await sync({}, admin)).plan === null, 'an admin of the app has no limit');

await sendPlans('testing', 5, ['acct_admin']);
ok((await sync({})).plan === null && (await sync({}, admin)).plan.testing === true, 'testing limits only the account admins');
ok((await sendPlans('perhaps', 6)).s === 400 && (await hub('GET', '/plans/other')).s === 404, 'a message that is not right is refused');
ok((await call('POST', '/api/me/delete', { password: 'patpass123', confirm: 'DELETE' }, pat)).s === 200
  && (await db.query("SELECT 1 FROM plan_people WHERE tavvi_sub='acct_pat'")).rowCount === 0, 'deleting the account deletes its plan');

await db.end();
console.log(fails ? `\n${fails} failed` : '\nPaid plans: all passed');
process.exit(fails ? 1 : 0);
