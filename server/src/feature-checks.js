// The app's own checks of its features (HUB_INTEGRATION.md, Checks). Each one uses a feature the way a person would and looks
// at the result, as two made-up people who are deleted again straight after. They run every night and after an update
// (jobs.js), the tests run them on every change (server/test/feature-checks.test.mjs), and the Network Manager shows
// them under Apps -> Checks. Nobody ticks anything off, so a new feature brings its check: add it to CHECKS.
//
// Rules: an id never changes; the name says what works when it passes; only the made-up people's data is touched; nothing
// is sent to anyone, counted in the statistics or put in the activity log. Claim PDFs, the receipt scanner and CSV files are
// made on the phone, so e2e/app.test.mjs checks those.
import crypto from 'node:crypto';
import { query } from './db.js';
import { api } from './api.js';
import { authenticate, hashPassword, signToken, verifyPassword } from './auth.js';
import { CHECK_PERSON, deleteUser } from './people.js';
import { exportFor } from './support.js';
import { encryptionWorks } from './settings.js';
import { changelog } from './changelog.js';

const must = (ok, message) => { if (!ok) throw new Error(message); };
const now = () => new Date().toISOString();
// The smallest real PNG: one clear pixel.
const PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Calls one of the app's own addresses as this person, through the same code a phone's request reaches. */
async function call(person, method, path, body = {}, { type, raw } = {}) {
  const found = api.match(method, path);
  must(found?.handler, `${method} ${path} isn't there any more`);
  let sent = null;
  const res = { headersSent: false, setHeader() {}, writeHead() { return res; }, end(data) { res.headersSent = true; sent = data ?? null; } };
  const out = await found.handler({
    method, params: found.params, body, rawBody: raw, ip: 'automatic check', url: new URL(path, 'http://localhost'),
    headers: { authorization: `Bearer ${person.token}`, ...(type ? { 'content-type': type } : {}) },
  }, res);
  return sent ?? out;
}
const refused = (p, status) => p.then(() => false, (e) => e.status === status);
/** What a phone that has nothing yet gets when it syncs. */
const freshPhone = (person) => call(person, 'POST', '/api/sync', {});
async function send(person, rows) {
  const r = await call(person, 'POST', '/api/sync', rows);
  const no = r.rejected.find((x) => x.reason !== 'plan');
  must(!no, `a ${no?.kind} was refused`);
  return r;
}

export const CHECKS = [
  {
    id: 'sign-in', name: 'People can sign in, and a signed-out or blocked person is refused',
    async run({ one }) {
      const { rows: [u] } = await query('SELECT * FROM users WHERE id=$1', [one.id]);
      must(await verifyPassword(one.password, u.password_hash), 'the right password is refused');
      must(!(await verifyPassword(`${one.password}x`, u.password_hash)), 'a wrong password is accepted');
      must((await call(one, 'GET', '/api/auth/me')).user.id === one.id, 'a signed-in person is not recognised');
      const other = await session(u);
      await query('UPDATE sessions SET revoked_at=now() WHERE id=$1', [other.session]);
      must(await refused(authenticate({ headers: { authorization: `Bearer ${other.token}` } }), 401), 'a signed-out device still gets in');
      await query('UPDATE users SET is_active=false WHERE id=$1', [one.id]);
      const blocked = await refused(call(one, 'GET', '/api/auth/me'), 401);
      await query('UPDATE users SET is_active=true WHERE id=$1', [one.id]);
      must(blocked, 'a blocked person still gets in');
    },
  },
  {
    id: 'journeys', name: 'A journey saved on one phone reaches another, and can be changed and deleted',
    async run({ one }) {
      const trip = { id: crypto.randomUUID(), tripDate: '2026-01-05', description: 'Check', startOdometer: 100, endOdometer: 112.5, miles: 12.5, updatedAt: now() };
      const find = async () => (await freshPhone(one)).trips.find((t) => t.id === trip.id);
      await send(one, { trips: [trip] });
      const got = await find();
      must(got && Number(got.miles) === 12.5 && got.tripDate === '2026-01-05' && got.description === 'Check', "the journey didn't arrive as it was saved");
      await send(one, { trips: [{ ...trip, miles: 20, updatedAt: new Date(Date.now() + 1000).toISOString() }] });
      must(Number((await find()).miles) === 20, "a change to the journey didn't arrive");
      await send(one, { trips: [{ ...trip, miles: 5, updatedAt: new Date(Date.now() - 60000).toISOString() }] });
      must(Number((await find()).miles) === 20, 'an older change replaced a newer one');
      await send(one, { trips: [{ ...trip, deleted: true, updatedAt: new Date(Date.now() + 2000).toISOString() }] });
      must((await find()).deleted === true, "deleting the journey didn't reach the other phone");
    },
  },
  {
    id: 'rates-vehicles', name: 'Mileage rates, vehicles and the monthly report dates are kept and synced',
    async run({ one }) {
      const rate = { id: crypto.randomUUID(), label: 'Check', pencePerMile: 45, startDate: '2026-01-01', endDate: '2026-12-31', updatedAt: now() };
      const car = { id: crypto.randomUUID(), name: 'Check car', updatedAt: now() };
      await send(one, { rates: [rate], vehicles: [car], periodSettings: { days: { 'mileage:2026-01': 25 }, updatedAt: now() } });
      const got = await freshPhone(one);
      must(Number(got.rates.find((r) => r.id === rate.id)?.pencePerMile) === 45, "the rate didn't arrive");
      must(got.vehicles.find((v) => v.id === car.id)?.name === 'Check car', "the vehicle didn't arrive");
      must(got.periodSettings?.days['mileage:2026-01'] === 25, "the report date didn't arrive");
    },
  },
  {
    id: 'fuel-receipts', name: 'A fuel purchase keeps its receipt photo',
    async run({ one }) {
      const photo = crypto.randomUUID();
      await call(one, 'PUT', `/api/files/${photo}`, {}, { type: 'image/png', raw: PHOTO });
      const fuel = { id: crypto.randomUUID(), purchaseDate: '2026-01-05', amountPence: 4210, litres: 30.5, description: 'Check', receiptIds: [photo], updatedAt: now() };
      await send(one, { fuel: [fuel] });
      const got = (await freshPhone(one)).fuel.find((f) => f.id === fuel.id);
      must(got?.amountPence === 4210 && got.receiptIds[0] === photo, "the purchase didn't arrive with its receipt");
      must(PHOTO.equals(await call(one, 'GET', `/api/files/${photo}`)), 'the photo came back different');
    },
  },
  {
    id: 'private', name: "Nobody can see or change another person's journeys or receipts",
    async run({ one, two }) {
      const photo = crypto.randomUUID();
      const trip = { id: crypto.randomUUID(), tripDate: '2026-01-06', description: 'Mine', miles: 3, updatedAt: now() };
      await call(one, 'PUT', `/api/files/${photo}`, {}, { type: 'image/png', raw: PHOTO });
      await send(one, { trips: [trip] });
      must(await refused(call(two, 'GET', `/api/files/${photo}`), 404), "someone else's receipt can be opened");
      await send(two, { trips: [{ ...trip, description: 'Changed', updatedAt: new Date(Date.now() + 5000).toISOString() }] });
      must(!(await freshPhone(two)).trips.length, "someone else's journey can be seen");
      must((await freshPhone(one)).trips.find((t) => t.id === trip.id)?.description === 'Mine', "someone else's journey can be changed");
      must(await refused(call(two, 'GET', '/api/admin/status'), 403), 'an ordinary person can open the admin pages');
    },
  },
  {
    id: 'download', name: 'Download my data has everything the person saved',
    async run({ one }) {
      await send(one, { trips: [{ id: crypto.randomUUID(), tripDate: '2026-01-07', description: 'In my download', miles: 7, updatedAt: now() }] });
      const { rows: [u] } = await query('SELECT * FROM users WHERE id=$1', [one.id]);
      const data = JSON.stringify(await exportFor(u));
      must(data.includes('In my download'), 'the journey is missing');
      must(!data.includes(u.password_hash), 'the password hash is in it');
    },
  },
  {
    id: 'saved-keys', name: 'Saved keys and passwords are stored encrypted and can be read back',
    run: async () => must(encryptionWorks(), "a saved key can't be read back"),
  },
  {
    id: 'whats-new', name: "What's new lists the version that is running",
    async run({ one }) {
      const r = await call(one, 'GET', '/api/changelog');
      must(r.versions.length === changelog().length, 'versions are missing');
      must(r.versions[0]?.version === r.current, `it starts at ${r.versions[0]?.version}, and ${r.current} is running`);
    },
  },
];

async function session(user) {
  const { rows: [s] } = await query("INSERT INTO sessions (user_id, token_version, device) VALUES ($1,$2,'Automatic check') RETURNING id", [user.id, user.token_version]);
  return { session: s.id, token: signToken(user, s.id) };
}
async function person(n) {
  const password = crypto.randomBytes(18).toString('base64url');
  const { rows: [u] } = await query('INSERT INTO users (username, display_name, password_hash) VALUES ($1,$2,$3) RETURNING *',
    [`${CHECK_PERSON}${n}`, 'Automatic check', await hashPassword(password)]);
  return { id: u.id, password, ...(await session(u)) };
}
/** Takes the made-up people away, and any a stopped run left behind. */
async function tidy() {
  const { rows } = await query('SELECT * FROM users WHERE starts_with(username, $1)', [CHECK_PERSON]);
  for (const u of rows) { await query('DELETE FROM sessions WHERE user_id=$1', [u.id]); await deleteUser(u); }
}

/** Runs every check and keeps each result. */
export async function runFeatureChecks() {
  await tidy();
  const results = [];
  try {
    const people = { one: await person(1), two: await person(2) };
    for (const c of CHECKS) {
      let message = '';
      try { await c.run(people); } catch (e) { message = String(e.message || e).slice(0, 500); }
      results.push({ id: c.id, ok: !message, message });
    }
  } finally {
    await tidy();
  }
  for (const r of results) {
    await query(`INSERT INTO feature_checks (id, ok, message) VALUES ($1,$2,$3)
      ON CONFLICT (id) DO UPDATE SET ok=EXCLUDED.ok, message=EXCLUDED.message, at=now()`, [r.id, r.ok, r.message]);
  }
  return results;
}

/** Every check with its last result, failing first: { id, name, ok (null: not run yet), message, at }. */
export async function featureChecks() {
  const { rows } = await query('SELECT * FROM feature_checks');
  const rank = (c) => (c.ok === false ? 0 : c.ok === null ? 1 : 2);
  return CHECKS.map((c) => {
    const r = rows.find((x) => x.id === c.id);
    return { id: c.id, name: c.name, ok: r ? r.ok : null, message: r?.message || '', at: r?.at || null };
  }).sort((a, b) => rank(a) - rank(b));
}
