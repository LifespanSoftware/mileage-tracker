// Tests for the Tavvi.app network: the hub the Network Manager calls (/api/hub), the events the app sends it, and Sign in
// with Tavvi.app. A stand-in Tavvi.app (fake-tavvi.mjs) listens on TAVVI_PORT; the server is pointed at it.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { fakeTavvi } from './fake-tavvi.mjs';
import { startSmtpSink } from './smtp-sink.mjs';

const B = process.env.BASE;
let fails = 0;
const ok = (c, m, seen) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; if (seen !== undefined) console.log('     got', JSON.stringify(seen)); } };
async function call(method, p, body, token, headers = {}) {
  const r = await fetch(B + p, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
}
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const bank = await fakeTavvi({ port: Number(process.env.TAVVI_PORT), key: process.env.TAVVI_APP_KEY, app: B });
const mail = await startSmtpSink(Number(process.env.SMTP_PORT));
const until = async (fn) => { for (let i = 0; i < 50 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 100)); return fn(); };

const admin = (await call('POST', '/api/auth/login', { username: 'admin', password: 'adminpass123' })).j.token;
await call('POST', '/api/users', { username: 'erin@example.com', password: 'erinpass1', displayName: 'Erin', mustChangePassword: false }, admin);
const erin = (await call('POST', '/api/auth/login', { username: 'erin@example.com', password: 'erinpass1' })).j.token;
const sendNow = () => call('POST', '/api/admin/jobs/network-events/run', null, admin);
const event = async (type) => { await sendNow(); return bank.events.filter((e) => e.type === type); };
const set = (values) => call('PUT', '/api/admin/settings', { values }, admin);

// ── Who may call the hub ──
let r = await bank.hub('GET', '');
ok(r.s === 200 && r.j.app === 'mileage' && r.j.groups.includes('messages') && r.j.roles.includes('admin') && r.version === '1', 'GET /api/hub says the app, its groups and roles', r);
ok((await call('GET', '/api/hub/status')).s === 401, 'an unsigned call is refused');
ok((await bank.hub('GET', '/status', undefined, { k: 'another-key' })).s === 401, 'and one signed with another key');
ok((await bank.hub('GET', '/status', undefined, { at: Math.floor(Date.now() / 1000) - 400 })).s === 401, 'and one more than 5 minutes old');
ok((await bank.hub('GET', '/status', undefined, { signature: bank.sign('GET', '/api/hub/errors') })).s === 401, "and another address's signature");
ok((await call('GET', '/api/hub/status', null, admin)).s === 401, "an administrator's own sign-in doesn't open it");
ok((await bank.hub('GET', '/status', undefined, { version: '2' })).s === 400, 'an unknown X-Hub-Version is refused');
ok((await bank.hub('POST', '/jobs/health-check/run', {}, { actor: null })).s === 400, 'an action without X-Hub-Actor is refused');
ok((await bank.hub('GET', '/nothing-here')).s === 404, 'an address the app does not have is a 404');
r = await bank.hub('GET', '/status');
ok(r.j.version && r.j.database.ok && Array.isArray(r.j.needs_attention) && r.j.counts.users === 2, 'status', r.j);

// ── People ──
r = await bank.hub('GET', '/people?q=ERIN');
const erinRow = r.j.items?.[0];
ok(r.s === 200 && r.j.items.length === 1 && erinRow.name === 'Erin' && erinRow.email === 'erin@example.com' && erinRow.role === 'user' && erinRow.status === 'active'
  && erinRow.facts[0].value === 0 && !JSON.stringify(erinRow).includes('scrypt'), 'people finds someone by part of their name, with no secrets', r.j);
r = await bank.hub('GET', '/people?limit=1');
const two = await bank.hub('GET', `/people?limit=1&cursor=${r.j.next}`);
ok(r.j.items[0].username === 'admin' && two.j.items[0].id === erinRow.id && two.j.next === null, 'the list goes page by page', [r.j, two.j]);
const boss = r.j.items[0];
ok((await bank.hub('GET', '/people?status=blocked')).j.items.length === 0, 'and by status');
ok((await bank.hub('GET', '/people/not-an-id')).s === 404, 'an unknown person is a 404');
ok((await bank.hub('POST', `/people/${erinRow.id}/block`, {}, { actor: null })).s === 400, 'blocking needs to say who asked');
await call('POST', '/api/users', { username: 'gail@example.com', password: 'gailpass1', displayName: 'Gail', mustChangePassword: false }, admin);
const gailToken = (await call('POST', '/api/auth/login', { username: 'gail@example.com', password: 'gailpass1' })).j.token;
const gail = (await bank.hub('GET', '/people?q=gail')).j.items[0];
r = await bank.hub('POST', `/people/${gail.id}/block`, {});
ok(r.s === 200 && r.j.person.status === 'blocked' && (await call('GET', '/api/auth/me', null, gailToken)).s === 401
  && (await call('POST', '/api/auth/login', { username: 'gail@example.com', password: 'gailpass1' })).s !== 200, 'a blocked person is signed out and cannot sign in', r.j);
await bank.hub('POST', `/people/${gail.id}/unblock`, {});
ok((await call('POST', '/api/auth/login', { username: 'gail@example.com', password: 'gailpass1' })).s === 200 && (await call('GET', '/api/auth/me', null, gailToken)).s === 401, 'unblocked, they sign in again; the old sign-in stays ended');
await db.query('UPDATE users SET is_active=false, tavvi_blocked=true WHERE id=$1', [gail.id]);
ok((await bank.hub('POST', `/people/${gail.id}/unblock`, {})).s === 409, "a block from Tavvi.app isn't lifted here");
ok((await bank.hub('POST', `/people/${boss.id}/block`, {})).s === 409 && (await bank.hub('POST', `/people/${boss.id}/delete`, { confirm: 'admin' })).s === 409, 'the last admin is neither blocked nor deleted');
r = await bank.hub('POST', `/people/${gail.id}/export`, {});
ok(r.s === 200 && r.j.data.account.username === 'gail@example.com' && Array.isArray(r.j.data.journeys), 'their data can be downloaded');
ok((await bank.hub('POST', `/people/${gail.id}/delete`, { confirm: 'erin@example.com' })).s === 400 && (await bank.hub('POST', `/people/${gail.id}/delete`, {})).s === 400, 'a delete needs their own email');
ok((await bank.hub('POST', `/people/${gail.id}/delete`, { confirm: 'Gail@example.com' })).s === 200 && (await bank.hub('GET', `/people/${gail.id}`)).s === 404, 'and with it they are gone');
r = (await db.query("SELECT action FROM audit_log WHERE target='gail@example.com' AND actor LIKE 'Network Manager: %' ORDER BY id")).rows.map((x) => x.action);
ok(r.join() === 'user.update,user.update,account.export,user.delete', 'each is in the activity log, with who asked', r);

// ── Messages, ideas and their events ──
await call('POST', '/api/feedback', { kind: 'problem', text: 'The report is blank', page: 'report' }, erin);
await call('POST', '/api/feedback', { kind: 'idea', text: 'Dark mode\nplease' }, erin);
r = await bank.hub('GET', '/messages?status=new');
const problem = r.j.items[0];
ok(r.j.items.length === 1 && problem.kind === 'problem' && problem.page === 'report' && problem.email === 'erin@example.com', 'a problem report is in messages, an idea is not', r.j);
ok((await event('problem.reported')).some((e) => e.data.id === problem.id && e.data.text === 'The report is blank'), 'and arrives as an event');
ok((await event('idea.suggested')).some((e) => e.data.title === 'Dark mode'), 'so does the idea');
r = await bank.hub('POST', `/messages/${problem.id}/reply`, { text: 'Fixed in the next version.' });
ok(r.s === 200 && r.j.message.status === 'answered' && r.j.message.thread.length === 2 && r.j.message.thread[1].by === 'Network Manager: Owner', 'a reply from the Network Manager is kept with the message', r.j);
const isReply = (m) => m.to === 'erin@example.com' && /Fixed in the next version/.test(m.text);
let got; for (let i = 0; i < 5 && !(got && isReply(got)); i++) got = await mail.next(5000).catch(() => null);
ok(got && isReply(got), 'and emailed in the app\'s name');
await bank.hub('POST', `/messages/${problem.id}/reply`, { text: 'It is out now.' });
r = await bank.hub('GET', `/messages/${problem.id}`);
ok(r.j.thread.length === 3 && r.j.text === 'The report is blank', 'the whole conversation comes back', r.j);
ok((await bank.hub('POST', `/messages/${problem.id}/status`, { status: 'closed' })).j.message.status === 'closed', 'and it can be closed');
ok((await event('message.updated')).length === 3, 'each change is an event');
ok((await bank.hub('GET', '/messages/not-an-id')).s === 404, 'an unknown message is a 404');

r = await bank.hub('GET', '/todo');
const idea = r.j.items.find((x) => x.title === 'Dark mode');
ok(idea?.kind === 'idea' && idea.status === 'new', 'the idea is in to-do', r.j);
ok((await bank.hub('POST', `/todo/${idea.id}/roadmap`, {})).j.item.status === 'added', 'an idea can be added to the roadmap');
r = await bank.hub('POST', '/todo', { title: 'Check the rates', priority: 'high' });
ok(r.j.item.kind === 'todo' && r.j.item.priority === 'high', 'a to-do can be added', r.j);
ok((await bank.hub('PATCH', `/todo/${r.j.item.id}`, { status: 'done' })).j.item.status === 'done', 'and ticked off');
ok((await bank.hub('PATCH', `/todo/${r.j.item.id}`, { status: 'nonsense' })).s === 400, 'an unknown status is refused');

// ── Approvals ──
const ask = async () => (await db.query("INSERT INTO change_requests (kind, params, summary) VALUES ('run_job', '{\"job\":\"receipt-tidy\"}', 'Tidy the photos') RETURNING id")).rows[0].id;
let id = await ask();
await db.query("INSERT INTO users (username, password_hash, self_signup, pending_approval) VALUES ('newbie@example.com', 'x', true, true), ('other@example.com', 'x', true, true)");
r = await bank.hub('GET', '/approvals');
ok(r.j.items.length === 3 && r.j.items.some((x) => x.id === String(id) && x.kind === 'claude_change') && r.j.items.filter((x) => x.kind === 'new_user').length === 2, "Claude's request and the people waiting are in approvals", r.j);
const person = (name) => r.j.items.find((x) => x.requested_by === name).id;
const [newbie, other] = [person('newbie@example.com'), person('other@example.com')];
r = await bank.hub('POST', `/approvals/${id}/approve`, {});
ok(r.j.approval?.status === 'applied', 'approving a request applies it', r.j);
ok((await bank.hub('POST', `/approvals/${id}/refuse`, {})).s === 404, 'it is decided once');
await bank.hub('POST', `/approvals/${newbie}/approve`, {});
await bank.hub('POST', `/approvals/${other}/refuse`, {});
const { rows: people } = await db.query("SELECT username, pending_approval FROM users WHERE username IN ('newbie@example.com','other@example.com')");
ok(people.length === 1 && people[0].pending_approval === false, 'one person let in, the other turned away', people);
ok((await event('approval.decided')).length === 3, 'each decision is an event');

// ── Errors, audit, jobs, backups, updates ──
await call('POST', '/api/errors', { message: 'Boom in the app' }, erin);
r = await bank.hub('GET', '/errors?status=open');
const boom = r.j.items.find((e) => /Boom/.test(e.message));
ok(!!boom, 'errors are listed', r.j);
ok((await event('error.new')).some((e) => /Boom/.test(e.data.message)), 'a new error is an event');
ok((await bank.hub('POST', `/errors/${boom.id}/resolve`, {})).j.error.status === 'resolved', 'an error can be resolved');
await call('POST', '/api/errors', { message: 'Boom in the app' }, erin);
ok((await event('error.reopened')).length === 1 && (await bank.hub('GET', `/errors/${boom.id}`)).j.status === 'open', 'and reopens when it happens again');
r = await bank.hub('GET', '/audit?q=network%20manager:&limit=5');
ok(r.j.items.length === 5 && r.j.items.every((a) => /Network Manager/.test(a.actor)) && r.j.next, 'the activity log says who in the Network Manager did it', r.j);
r = await bank.hub('GET', `/audit?q=network%20manager:&limit=5&cursor=${r.j.next}`);
ok(r.j.items.length > 0, 'and pages on');
r = await bank.hub('POST', '/jobs/receipt-tidy/run', {});
ok(r.j.ok && (await bank.hub('GET', '/jobs')).j.items.find((j) => j.id === 'receipt-tidy').last_run.ok, 'a job can be run', r.j);
r = await bank.hub('POST', '/backups/run', {});
ok(r.j.ok && (await bank.hub('GET', '/backups')).j.last.ok, 'a backup can be made', r.j);
ok((await event('backup.finished')).length === 1, 'and comes back as an event');
r = await bank.hub('GET', '/updates');
ok(r.j.newest === '9.9.9' && r.j.available && r.j.kept_versions.some((v) => v.version === '0.9.0' && v.can_go_back), 'updates', r.j);
ok((await bank.hub('POST', '/updates/go-back', { version: '5.5.5' })).s === 400, "a version that isn't kept can't be gone back to");
ok((await bank.hub('POST', '/updates/install', {})).j.requested === 'install', 'an update can be asked for');

// ── Checklist, statistics, legal, switches ──
r = await bank.hub('GET', '/checklist');
const line = r.j.items[0];
if (line) {
  ok((await bank.hub('POST', `/checklist/${line.id}/mark`, { result: 'pass' })).j.line.result === 'pass' && (await bank.hub('GET', '/checklist')).j.items[0].mark.result === 'pass', 'a checklist line can be marked');
  ok((await event('checklist.marked')).length === 1, 'and the mark is an event');
}
const trip = { id: '11111111-1111-4111-8111-111111111111', tripDate: '2026-12-01', description: 'Cardiff', miles: 12, updatedAt: new Date().toISOString() };
await call('POST', '/api/sync', { trips: [trip] }, erin);
await call('POST', '/api/sync', { trips: [{ ...trip, miles: 13, updatedAt: new Date(Date.now() + 1000).toISOString() }] }, erin);
const today = new Date().toISOString().slice(0, 10);
await until(async () => (await bank.hub('GET', `/stats?day=${today}`)).j.actions?.journeys_added);
r = await bank.hub('GET', `/stats?day=${today}`);
ok(r.j.active.day === 2 && r.j.active.month === 2 && r.j.signins >= 2 && r.j.actions.journeys_added === 1, 'statistics count people and journeys, an edit is not a new journey', r.j);
ok(!/erin/i.test(JSON.stringify(r.j)), 'and name nobody');
ok((await bank.hub('GET', '/stats?day=2026-02-31')).s === 400, "a day that doesn't exist is refused");
r = await bank.hub('PUT', '/legal', { documents: [{ kind: 'privacy', version: '3', effective: '2026-12-01', html: '<p>From the Network Manager</p>' }] });
ok(r.j.saved === 1 && /From the Network Manager/.test((await call('GET', '/privacy')).j), 'published legal copy shows on /privacy', r);
r = await bank.hub('PUT', '/maintenance', { on: true, message: 'Back at noon' });
ok(r.j.on && (await call('POST', '/api/sync', {}, erin)).j.error === 'Back at noon', 'maintenance can be switched on', r.j);
ok((await bank.hub('PUT', '/maintenance', { on: false })).j.on === false, 'and off again while it is on');
ok((await bank.hub('PUT', '/flags/journeyImport', { on: false })).j.on === false && (await bank.hub('GET', '/flags')).j.items.find((f) => f.name === 'journeyImport').on === false, 'a feature can be switched off');
await bank.hub('POST', '/announcements', { text: 'New rates in April', level: 'info' });
ok((await call('GET', '/api/announcements')).j.announcements.some((a) => a.text === 'New rates in April'), 'an announcement shows in the app');
{
  const id = '0b9f6a52-6f0e-4a57-9a58-2f1c5f0f8a01';
  const shown = async () => (await call('GET', '/api/announcements')).j.announcements.filter((a) => a.id === id);
  ok((await bank.hub('POST', '/announcements', { id, text: 'Maintenance on Sunday', level: 'warning' })).j.id === id, "it keeps the Network Manager's id");
  await bank.hub('POST', '/announcements', { id, text: 'Maintenance on Monday', level: 'important' });
  let now = await shown();
  ok(now.length === 1 && now[0].text === 'Maintenance on Monday' && now[0].level === 'important', 'the same id again changes it', now);
  await bank.hub('POST', '/announcements', { id, text: 'Later', from: new Date(Date.now() + 86_400_000).toISOString() });
  ok((await shown()).length === 0, 'and it waits for its start');
  ok((await bank.hub('POST', '/announcements', { id: 'nope', text: 'x' })).s === 400, 'an id that is not one is refused');
  ok((await bank.hub('DELETE', `/announcements/${id}`)).s === 200 && (await bank.hub('DELETE', `/announcements/${id}`)).s === 404, 'the Network Manager can end it, once');
}

// ── The outbox when the bank is down ──
await sendNow();
bank.down = true;
const before = bank.events.length;
for (let i = 0; i < 3; i++) await call('POST', '/api/contact', { message: `Down ${i}` }, erin);
r = await sendNow();
ok(r.j.run.status === 'ok' && /3 will be tried again/.test(r.j.run.result), 'with the bank stopped the events are kept', r.j);
await db.query("UPDATE hub_outbox SET at = now() - interval '2 hours' WHERE sent_at IS NULL");
ok((await call('GET', '/api/admin/attention', null, admin)).j.items.some((i) => /isn't getting this app's events/.test(i.title)), 'waiting over an hour shows in Needs attention');
bank.down = false;
bank.dropIds = true;
await db.query('UPDATE hub_outbox SET next_try_at = now() WHERE sent_at IS NULL');
await sendNow();
bank.dropIds = false;
await db.query('UPDATE hub_outbox SET next_try_at = now() WHERE sent_at IS NULL');
await sendNow();
const downs = bank.events.slice(before).filter((e) => /^Down/.test(e.data.text));
ok(downs.length === 3 && (await db.query('SELECT 1 FROM hub_outbox WHERE sent_at IS NULL')).rowCount === 0, 'they arrive once it is back, none lost and none twice', downs.length);
r = await bank.hub('GET', '/changes?limit=5');
const second = await bank.hub('GET', `/changes?limit=5&since=${r.j.next}`);
ok(r.j.items.length === 5 && second.j.items.length === 5 && !second.j.items.some((e) => r.j.items.some((x) => x.id === e.id)), 'changes pages through every event');

// ── Sign in with Tavvi.app ──
/** Sign in as a person at the stand-in Tavvi.app. Returns the last answer, following redirects as a browser would. */
async function signIn(person, { next = '/', link } = {}) {
  bank.person = person;
  const jar = new Map();
  const go = async (url, init = {}) => {
    const x = await fetch(url, { ...init, redirect: 'manual', headers: { ...(url.startsWith(B) ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...init.headers } });
    for (const c of x.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split(/=(.*)/s); if (/Max-Age=0/.test(c)) jar.delete(k); else jar.set(k, v); }
    return x;
  };
  let url = `${B}/auth/tavvi/start?next=${encodeURIComponent(next)}`;
  let res;
  for (let i = 0; i < 8; i++) {
    res = await go(url);
    const to = res.headers.get('location');
    if (!to) break;
    url = new URL(to, url).href;
    if (/tavvi\?code=|tavvi_code=/.test(url)) return { url, jar, go };
  }
  let html = await res.text();
  if (link !== undefined && /Your password here/.test(html)) {
    res = await go(`${B}/auth/tavvi/link`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ t: /name="t" value="([^"]+)"/.exec(html)[1], password: link }) });
    if (res.headers.get('location')) return { url: new URL(res.headers.get('location'), B).href, jar, go };
    html = await res.text();
  }
  return { status: res.status, html, jar };
}
const cookie = (s) => ({ cookie: [...s.jar].map(([k, v]) => `${k}=${v}`).join('; ') });
const finish = (s, headers = cookie(s)) => call('POST', '/api/auth/tavvi', { code: s.url?.split('code=')[1] }, null, headers);

r = await call('GET', '/api/auth/options');
ok(r.j.signIn === 'both', 'the sign-in screen is told to offer Tavvi.app', r.j);
let s = await signIn({ sub: 'erin-1', email: 'erin@example.com', name: 'Erin T' });
ok(s.status === 200 && /Your password here/.test(s.html), 'an email that is already here asks for its password once');
s = await signIn({ sub: 'erin-1', email: 'erin@example.com', name: 'Erin T' }, { link: 'wrong' });
ok(/isn&#39;t the password|isn't the password/.test(s.html), 'the wrong one is refused');
s = await signIn({ sub: 'erin-1', email: 'erin@example.com', name: 'Erin T', version: 3 }, { link: 'erinpass1' });
ok((await finish(s, {})).s === 400, "the one-time code doesn't work in another browser");
r = await finish(s);
ok(r.s === 200 && r.j.user.username === 'erin@example.com' && r.j.user.tavviLinked && r.j.user.displayName === 'Erin T', 'the right one links it, and the app gets its usual session', r.j);
const erinTavvi = r.j.token;
ok((await finish(s)).s === 400, 'the code works once');
ok((await call('GET', '/api/auth/me', null, erinTavvi)).s === 200, 'the session works');
ok((await finish(await signIn({ sub: 'erin-1', email: 'moved@example.com', version: 3 }))).j.user.username === 'erin@example.com', 'next time they go straight in');
r = await call('GET', '/api/me/tavvi', null, erinTavvi);
ok(r.j.linked && r.j.apps.length === 1 && r.j.apps[0].name === 'LoopyKin' && /\/apps$/.test(r.j.links.apps), 'Settings shows their other Tavvi.app apps, https ones only', r.j);
r = await call('PUT', '/api/auth/me', { displayName: 'Erin Jones' }, erinTavvi);
ok(r.j.tavvi.sent && bank.seen.some((x) => x.method === 'PATCH' && x.body.name === 'Erin Jones'), 'a new name goes to their Tavvi.app account', r.j);

s = await signIn({ sub: 'stranger', email: 'stranger@example.com', name: 'Sam' });
ok(s.status === 403 && /invited/.test(s.html), 'someone not invited is turned away');
ok((await signIn({ sub: 'unsure', email: 'x@example.com', verified: false, role: 'user' })).status === 403, 'so is an unconfirmed email address');
r = await finish(await signIn({ sub: 'sam', email: 'sam@example.com', name: 'Sam', role: 'user' }));
ok(r.j.user.username === 'sam@example.com' && !r.j.user.isAdmin && r.j.user.hasPassword === false, 'someone invited at Tavvi.app gets an account', r.j);
const sam = r.j.token;
ok((await call('POST', '/api/auth/login', { username: 'sam@example.com', password: 'none' })).s === 401, 'with no password that works here');
s = await signIn({ sub: 'boss', email: 'boss@example.com', name: 'Boss', role: 'admin' });
ok(s.status === 403 && /two-step/.test(s.html), 'an administrator needs two-step at Tavvi.app');
r = await finish(await signIn({ sub: 'boss', email: 'boss@example.com', name: 'Boss', role: 'admin', amr: ['pwd', 'otp'] }));
ok(r.j.user?.isAdmin === true, 'and gets in with it', r.j);
await call('POST', '/api/users/invite', { username: 'ivy@example.com' }, admin);
r = await finish(await signIn({ sub: 'ivy', email: 'ivy@example.com', name: 'Ivy' }));
ok(r.j.user?.username === 'ivy@example.com' && !r.j.user.invitePending, 'someone invited here by email can start with Tavvi.app', r.j);

// ── Logout, blocking and roles from Tavvi.app ──
ok((await bank.logout('erin-1')).status === 200 && (await call('GET', '/api/auth/me', null, erinTavvi)).s === 401, 'signing out at Tavvi.app ends the session here');
ok((await bank.event('sam', 'account.blocked')).status === 202 && (await call('GET', '/api/auth/me', null, sam)).s === 401, 'blocked at Tavvi.app: signed out here');
ok((await signIn({ sub: 'sam', email: 'sam@example.com', role: 'user' })).status === 403, 'and refused');
await bank.event('sam', 'account.unblocked');
ok((await finish(await signIn({ sub: 'sam', email: 'sam@example.com', role: 'user' }))).s === 200, 'unblocked there: in again');
const samId = (await db.query("SELECT id FROM users WHERE username='sam@example.com'")).rows[0].id;
await call('PATCH', `/api/users/${samId}`, { isActive: false }, admin);
await bank.event('sam', 'account.unblocked');
ok((await db.query('SELECT is_active FROM users WHERE id=$1', [samId])).rows[0].is_active === false, "an administrator's own block stays");
await call('PATCH', `/api/users/${samId}`, { isActive: true }, admin);
await bank.event('sam', 'access.changed', { role: 'admin' }, 'jti-1');
ok((await db.query('SELECT is_admin FROM users WHERE id=$1', [samId])).rows[0].is_admin, 'a role given at Tavvi.app applies');
await bank.event('sam', 'access.changed', { role: 'user' });
await bank.event('sam', 'access.changed', { role: 'admin' }, 'jti-1');
ok(!(await db.query('SELECT is_admin FROM users WHERE id=$1', [samId])).rows[0].is_admin, 'and a repeated event is ignored');
await bank.event('erin-1', 'account.updated', { version: 20, name: 'Erin Updated' });
await bank.event('erin-1', 'account.updated', { version: 12, name: 'Erin Old' });
ok((await db.query("SELECT display_name FROM users WHERE tavvi_sub='erin-1'")).rows[0].display_name === 'Erin Updated', 'a newer profile applies, an older one does not');
ok((await fetch(`${B}/api/tavvi/events`, { method: 'POST', body: 'eyJhbGciOiJub25lIn0.e30.' })).status === 400, 'an event that is not signed is refused');

// ── Deleting an account without a password ──
r = await finish(await signIn({ sub: 'sam', email: 'sam@example.com', role: 'user' }));
await db.query("UPDATE sessions SET created_at = now() - interval '1 hour' WHERE user_id=$1", [samId]);
ok((await call('POST', '/api/me/delete', { confirm: 'DELETE' }, r.j.token)).s === 403, 'deleting an account with no password needs a fresh sign-in');
r = await finish(await signIn({ sub: 'sam', email: 'sam@example.com', role: 'user' }));
ok((await call('POST', '/api/me/delete', { confirm: 'DELETE' }, r.j.token)).s === 200, 'and works after one');

// ── The Claude connector's sign-in page ──
const client = (await call('POST', '/oauth/register', { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] })).j;
const authorize = `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', state: 'st' })}`;
ok(/Sign in with Tavvi.app and connect/.test((await call('GET', authorize)).j), "Claude's sign-in page offers Tavvi.app");
s = await signIn({ sub: 'boss', email: 'boss@example.com', role: 'admin', amr: ['otp'] }, { next: authorize });
let back = await s.go(s.url);
ok(back.status === 303 && /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=[\w-]+&state=st$/.test(back.headers.get('location')), 'and an administrator comes back connected', back.headers.get('location'));
s = await signIn({ sub: 'erin-1', email: 'erin@example.com' }, { next: authorize });
back = await s.go(s.url);
ok(back.status === 401 && /Only administrators/.test(await back.text()), 'someone else does not');

// ── Tavvi.app only, the recovery address, and switched off ──
await set({ SIGN_IN_MODE: 'tavvi' });
ok((await call('POST', '/api/auth/login', { username: 'admin', password: 'adminpass123' })).s === 401, 'with Tavvi.app only, a password is not enough');
const recover = async (password) => call('POST', '/api/auth/login', { username: 'locked@example.com', password, recovery: true });
await db.query("INSERT INTO users (username, display_name, password_hash, is_admin) SELECT 'locked@example.com', 'Lou', password_hash, true FROM users WHERE username='admin'");
r = await recover('adminpass123');
ok(r.s === 401 && /create-admin/.test(r.j.error), "and an administrator's doesn't work at the recovery address either, until it's opened on the server", r);
const command = spawnSync(process.execPath, [fileURLToPath(new URL('../src/create-admin.js', import.meta.url)), 'locked@example.com', 'back-in-again-1'], { env: process.env, encoding: 'utf8' });
ok(command.status === 0, 'create-admin runs beside the server', command.stderr);
const left = async () => (await db.query("SELECT extract(epoch FROM recovery_until - now())::float / 3600 AS h FROM users WHERE username='locked@example.com'")).rows[0].h;
const hours = await left();
ok(hours > 23.9 && hours <= 24, 'it opens the recovery address for 24 hours', hours);
ok((await recover('back-in-again-1')).s === 200, 'where the new password works');
ok((await call('POST', '/api/auth/login', { username: 'locked@example.com', password: 'back-in-again-1' })).s === 401, 'and nowhere else');
await db.query("UPDATE users SET recovery_until = now() - interval '1 minute' WHERE username='locked@example.com'");
ok((await recover('back-in-again-1')).s === 401, 'it closes by itself after that');
await db.query("UPDATE users SET recovery_until = now() + interval '1 hour', tavvi_sub = 'locked-1' WHERE username='locked@example.com'");
ok((await finish(await signIn({ sub: 'locked-1', email: 'locked@example.com', role: 'admin', amr: ['otp'] }))).s === 200, 'signing in with Tavvi.app works');
ok((await left()) === null && (await recover('back-in-again-1')).s === 401, 'and closes the recovery address at once');
ok((await call('POST', '/api/auth/login', { username: 'erin@example.com', password: 'erinpass1', recovery: true })).s === 401, 'and nobody else');
await set({ SIGN_IN_MODE: 'local' });
ok((await signIn({ sub: 'erin-1', email: 'erin@example.com' })).status === 403, 'switched off, Tavvi.app sign-in is refused');
ok((await bank.logout('erin-1')).status === 200, 'while signing out from there still works');

// ── Test button and the one key for everything ──
r = await call('POST', '/api/admin/settings/test-tavvi', null, admin);
ok(r.j.ok && r.j.signIn.ok && r.j.off.includes('Pictures') && r.j.addresses.callback === `${B}/auth/tavvi/callback`, 'Test checks the key and the sign-in client', r.j);
ok(!JSON.stringify(r.j).includes(process.env.TAVVI_APP_KEY), 'and never shows the key');
ok((await call('POST', '/api/admin/settings/test-knowledge-bank', null, admin)).j.anthropic === true, 'AI goes through the same key');
id = await ask();
await bank.hub('POST', `/approvals/${id}/refuse`, {});
ok(await until(() => bank.seen.some((x) => x.path === '/v1/memory/feedback' && x.body.approved === false)), 'so does what the owner says no to');

// ── Pictures on cdn.tavvi.app, and the welcome page's sharing card ──
const upload = async () => (await call('POST', '/api/admin/jobs/pictures/run', null, admin)).j;
r = await upload();
ok(/Not uploaded: Pictures is not switched on/.test(JSON.stringify(r)), 'with Pictures off the job says so and nothing breaks', r);
ok((await (await fetch(`${B}/welcome`)).text()).includes('src="/welcome-log.png"'), "and the welcome page uses the server's own copy");
bank.pictures = true;
await upload();
const page = await (await fetch(`${B}/welcome`)).text();
ok(page.includes('src="https://cdn.tavvi.app/mileage/welcome-log-abcd1234.png"') && page.includes('property="og:image" content="https://cdn.tavvi.app/mileage/icon-512-abcd1234.png"'), 'switched on, the pictures come from cdn.tavvi.app');
ok(page.includes(`<link rel="canonical" href="${B}/welcome">`) && JSON.parse(/ld\+json">(.*?)<\/script>/s.exec(page)[1])['@graph'].length === 3, 'with a canonical link and structured data');
const once = bank.media;
await upload();
ok(once === 4 && bank.media === 4, 'each picture is uploaded once', bank.media);

// ── Forgot password asks for the check that you are a person ──
ok((await call('GET', '/api/auth/options')).j.altcha?.script, 'the sign-in screen is told to show the check');
ok((await call('POST', '/api/auth/forgot', { username: 'erin@example.com' })).s === 400, 'a reset without it is refused');
ok((await call('POST', '/api/auth/forgot', { username: 'erin@example.com', altcha: 'good' })).s === 200, 'and with it goes through');

await db.end();
await bank.close();
mail.close?.();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
