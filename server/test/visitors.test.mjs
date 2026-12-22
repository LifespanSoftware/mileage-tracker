// Page visits and page speed: what a report adds, how it's summed up, and that nothing about the visitor is kept.
//   BASE=http://localhost:3000 DATABASE_URL=… node test/visitors.test.mjs   (run.mjs starts the server)
import { countsFor, summarise } from '../src/visitors.js';

const BASE = process.env.BASE;
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

ok(same(countsFor({ page: 'landing', device: 'phone', opened: true, outside: true }), ['visit:landing:phone', 'visit-from-outside:landing:phone']), 'an opened page adds a visit, and one from another site');
ok(same(countsFor({ page: 'app', device: 'computer', lcp: 2500, cls: 0, inp: 99999 }), ['speed:app:computer:lcp:4', 'speed:app:computer:cls:0', 'speed:app:computer:inp:10']), 'measurements become ranges');
ok([null, {}, { page: '/secret/address', device: 'phone', opened: true }, { page: 'toString', device: 'phone', opened: true }, { page: 'app', device: 'tv', opened: true }, { page: 'app', device: 'phone', lcp: '1' }, { page: 'app', device: 'phone', lcp: -1 }].every((b) => countsFor(b) === null), 'anything else is refused');
ok(summarise('lcp', []) === null && same(summarise('lcp', [0, 0, 0, 0, 4]), { loads: 4, p75: 2375, rating: 'good' }), 'three in four, within the range');
ok(summarise('lcp', [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3]).p75 === 12000 && summarise('cls', [0, 0, 0, 0, 0, 0, 0, 0, 1]).rating === 'poor', 'the slowest range gives its lower edge, rated poor');

const post = (body) => fetch(`${BASE}/api/public/visit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
ok((await post({ page: 'landing', device: 'phone', opened: true, outside: true })).status === 200, 'a visit is counted without signing in');
await post({ page: 'landing', device: 'phone', opened: true });
await post({ page: 'landing', device: 'phone', lcp: 900, cls: 0.02 });
ok((await post({ page: 'nope', device: 'phone', opened: true })).status === 400, 'an unknown page is refused');
ok((await fetch(`${BASE}/api/admin/visitors`)).status === 401, 'the totals are for administrators');
const login = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'adminpass123' }) })).json();
const auth = { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' };
const seen = await (await fetch(`${BASE}/api/admin/visitors`, { headers: auth })).json();
ok(seen.pages?.length === 1 && seen.pages[0].visits === 2 && seen.pages[0].fromOutside === 1 && seen.pages[0].lcp.loads === 1 && seen.pages[0].inp === null, 'the totals add up');
const { default: pg } = await import('pg');
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const { rows } = await db.query("SELECT name FROM usage_counts WHERE name ~ '^(visit|speed)' ORDER BY name");
await db.end();
ok(same(rows.map((r) => r.name), ['speed:landing:phone:cls:1', 'speed:landing:phone:lcp:1', 'visit-from-outside:landing:phone', 'visit:landing:phone']), 'only counts are kept');
for (const p of ['/welcome', '/help', '/privacy', '/signup']) ok((await (await fetch(BASE + p)).text()).includes('src="/speed.js"'), `${p} loads the counter`);
let last;
for (let i = 0; i < 245; i++) last = (await post({ page: 'landing', device: 'phone', opened: true })).status;
ok(last === 429, 'one address can only add so many');
console.log(fails ? `\n${fails} FAILED` : '\nAll visitor checks passed');
process.exit(fails ? 1 : 0);
