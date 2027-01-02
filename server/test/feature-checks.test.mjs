// Every check of the app's features (src/feature-checks.js) passes, leaves nothing behind, and notices a feature that breaks.
//   ONLY=feature-checks.test.mjs node test/run.mjs
import pg from 'pg';
import { networkManager } from './network-manager.mjs';

const base = process.env.BASE;
const nm = networkManager(base, process.env.TAVVI_APP_KEY);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let failed = 0;
const ok = (cond, name, got) => { if (!cond) failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond && got !== undefined) console.log('  ', JSON.stringify(got)); };
const counts = async () => (await db.query(`SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM sessions) AS sessions, (SELECT count(*) FROM trips) AS trips,
  (SELECT count(*) FROM receipt_files) AS photos, (SELECT count(*) FROM usage_counts) AS counted, (SELECT count(*) FROM active_days) AS active, (SELECT count(*) FROM audit_log WHERE action <> 'job.run') AS activity`)).rows[0];
const run = () => nm.hub('POST', '/jobs/feature-checks/run', {});
const attention = async () => (await nm.hub('GET', '/status')).j.needs_attention.map((n) => n.title);

ok((await nm.hub('GET', '/')).j.groups.includes('checks'), 'the app says it has checks');
await db.query("INSERT INTO users (username, password_hash) VALUES ('automatic-check-1', 'none')"); // left by a run that was cut short
const before = { ...(await counts()), users: '1' };
ok((await run()).j.ok, 'the job runs');
const items = (await nm.checks());
for (const c of items) ok(c.ok === true && c.at, `check: ${c.name}`, c);
ok(JSON.stringify(await counts()) === JSON.stringify(before), 'nothing is left behind, counted or logged', { before, after: await counts() });
ok(!(await attention()).some((t) => /stopped working/.test(t)), 'nothing needs attention');

await db.query("ALTER TABLE vehicles ADD CONSTRAINT broken CHECK (name <> 'Check car')");
await run();
const [first, ...rest] = await nm.checks();
ok(first.id === 'rates-vehicles' && first.ok === false && first.message && rest.every((c) => c.ok), 'a feature that breaks fails its own check, listed first', first);
ok((await attention()).includes('1 feature stopped working'), 'and needs attention');
await db.query('ALTER TABLE vehicles DROP CONSTRAINT broken');
await run();
ok((await nm.checks()).every((c) => c.ok), 'mended, it passes again');

await db.end();
console.log(failed ? `${failed} failed` : 'All passed');
process.exit(failed ? 1 : 0);
