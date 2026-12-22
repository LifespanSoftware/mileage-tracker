// The network database, against a real server that restarts itself: the settings from a stand-in Tavvi.app, a copy, moving
// onto it, backups while there, a changed password, and moving back with nothing lost.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { fakeTavvi } from './fake-tavvi.mjs';

const B = process.env.BASE;
let fails = 0;
const ok = (c, m, seen) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; if (seen !== undefined) console.log('     got', JSON.stringify(seen)); } };
async function call(method, p, body, token) {
  const r = await fetch(B + p, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
}
const sql = async (url, text, params) => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
};
const own = process.env.DATABASE_URL;
const NAME = 'mileage_test_netdb_net';
const at = (user, password) => { const u = new URL(own); u.pathname = `/${NAME}`; if (user) { u.username = user; u.password = password; } return u.href; };
const settings = (password) => ({ url: at(NAME, password), host: 'db.example', port: 5432, database: NAME, user: NAME, password, ssl: 'off' });

// The database as the Network Manager makes it: owned by a role that may do nothing else.
await sql(own, `DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
await sql(own, `DROP ROLE IF EXISTS ${NAME}`);
await sql(own, `CREATE ROLE ${NAME} LOGIN PASSWORD 'first-pw' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 40`);
await sql(own, `CREATE DATABASE ${NAME} OWNER ${NAME}`);

const bank = await fakeTavvi({ port: Number(process.env.TAVVI_PORT), key: process.env.TAVVI_APP_KEY, app: B });
const admin = (await call('POST', '/api/auth/login', { username: 'admin', password: 'adminpass123' })).j.token;
await call('POST', '/api/users', { username: 'erin', password: 'erinpass1', mustChangePassword: false }, admin);
const erin = (await call('POST', '/api/auth/login', { username: 'erin', password: 'erinpass1' })).j.token;
const act = (action, token = admin) => call('POST', '/api/admin/network-database', { action }, token);
/** After a move: until the app answers again, running on the database it should. */
async function back(use) {
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const r = await call('GET', '/api/admin/network-database', null, admin).catch(() => null);
    if (r?.s === 200 && r.j.inUse.use === use) return r.j;
  }
  return null;
}
const addVehicle = async (name) => {
  const epoch = (await call('POST', '/api/sync', {}, erin)).j.epoch;
  return call('POST', '/api/sync', { epoch, vehicles: [{ id: crypto.randomUUID(), name, updatedAt: new Date().toISOString() }] }, erin);
};
const names = async (url) => (await sql(url, 'SELECT name FROM vehicles ORDER BY name')).map((r) => r.name);

// ── Before it is switched on ──
ok((await call('GET', '/api/admin/network-database', null, erin)).s === 403 && (await act('copy', erin)).s === 403, 'only admins see or use it');
let r = await call('GET', '/api/admin/network-database', null, admin);
ok(r.s === 200 && !r.j.ok && /Network database is off/.test(r.j.error) && r.j.inUse.use === 'own', "off in the Network Manager, it says so in the bank's words", r.j);
ok((await act('nonsense')).s === 400, 'an unknown action is refused');
bank.database = settings('first-pw');
r = await act('refresh');
ok(r.j.ok && r.j.database === NAME && !JSON.stringify(r.j).includes('first-pw'), 'switched on, it connects, and the password is not shown', r.j);
ok(!JSON.stringify(await sql(own, 'SELECT * FROM network_database')).includes('first-pw'), 'and is stored encrypted');

// ── A copy ──
await addVehicle('Van');
r = await act('copy');
ok(r.s === 200 && r.j.ok && r.j.backup.endsWith('.dump') && r.j.tables.some((t) => t.name === 'vehicles' && t.rows === 1), 'Copy the data takes a backup and copies every table', r.j);
r = await bank.hub('POST', '/data/copy', {});
ok(r.s === 200 && r.j.ok && (await bank.hub('GET', '/data')).j.lastCopy.by === 'Network Manager: Owner', 'the Network Manager can start one too, and see the last one', r);
ok((await names(at())).join() === 'Van', 'the data is there');
await call('POST', '/api/admin/jobs/network-events/run', null, admin);
ok(bank.events.filter((e) => e.type === 'data.copied').length === 2, 'each copy is an event');
bank.database = { ...settings('first-pw'), url: at(NAME, 'first-pw').replace(NAME + '?', '').replace(/\/[^/]*$/, '/no_such_database') };
r = await act('refresh');
ok(!r.j.ok && r.j.inUse.use === 'own' && (await act('use-network')).s === 502, "a database that can't be reached moves nothing", r.j);
bank.database = settings('first-pw');
await act('refresh');

// ── Moving onto it ──
await addVehicle('Car');
r = await act('use-network');
ok(r.s === 200 && r.j.ok, 'Use the network database copies everything again and restarts', r.j);
let s = await back('network');
ok(s?.ok && s.inUse.by === 'admin' && s.inUse.wayBackOpen, 'the app is back, on the network database', s);
await addVehicle('Bike');
ok((await names(at())).join() === 'Bike,Car,Van' && (await names(own)).join() === 'Car,Van', 'new entries go there, and only there');
ok((await call('GET', '/api/health')).j.database === 2, 'versions from before the network database are refused by Go back');
ok((await sql(at(), "SELECT action FROM audit_log WHERE action='netdb.switched'")).length === 1, 'the move is in the activity log');
r = await call('POST', '/api/backups', {}, admin);
ok(r.j.results[0].target === 'network' && r.j.results[0].filename === 'mileage-1.dump.enc' && bank.backups.length === 1, 'Back up now asks the Network Manager', r.j);
r = await call('GET', '/api/backups', null, admin);
const old = r.j.backups.find((b) => b.target === 'local' && b.status === 'ok');
ok(r.j.config.network && r.j.config.schedule === 'nightly, by the Network Manager', 'its own daily backup is off');
ok((await call('POST', `/api/backups/${old.id}/restore`, { confirm: 'RESTORE' }, admin)).s === 409, "an old backup can't be restored over it");
const update = await new Promise((done) => { execFile(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'network-backup.js'), 'before-9.9.9'], { env: { ...process.env, TAVVI_APP_KEY: '', TAVVI_API_URL: '', JWT_SECRET: 'test-secret-test-secret-test-secret-test' }, encoding: 'utf8' }, (error, stdout, stderr) => done({ error, stdout, stderr })); });
ok(!update.error && /mileage-2/.test(update.stdout) && bank.backups[1] === 'before-9.9.9', 'the updater gets a backup there before a new version', update);
ok((await act('copy')).s === 409, 'nothing to copy once it runs there');

// ── The password changes at the Network Manager ──
await sql(own, `ALTER ROLE ${NAME} PASSWORD 'second-pw'`);
bank.database = settings('second-pw');
await act('refresh');
await new Promise((x) => setTimeout(x, 2000));
s = await back('network');
await addVehicle('Truck');
ok(s?.ok && (await names(at())).includes('Truck'), 'a new password is picked up with a restart', s);

// ── And back ──
r = await act('use-own');
ok(r.s === 200 && r.j.ok, 'Use its own database again copies everything back', r.j);
s = await back('own');
ok(s && (await names(own)).join() === 'Bike,Car,Truck,Van', 'nothing done since the move is lost');
ok((await call('GET', '/api/health')).j.database === 1, 'and older versions can be gone back to again');
ok((await call('POST', '/api/backups', {}, admin)).j.results[0].target === 'local', 'its own backups are on again');
const at2 = (await call('POST', '/api/sync', {}, erin));
ok(at2.s === 200, 'people are still signed in');

await sql(own, `DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
await sql(own, `DROP ROLE IF EXISTS ${NAME}`);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
