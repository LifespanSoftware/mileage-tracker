// Help, support and legal for users, against a running server (fresh database, ADMIN_PASSWORD=adminpass123):
//   BASE=http://localhost:3000 node server/test/support.test.mjs
import crypto from 'node:crypto';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-test';
const { formStamp } = await import('../src/botcheck.js');
const B = process.env.BASE || 'http://localhost:3000';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
async function call(method, path, body, token, headers = {}) {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
}
const text = async (path, init) => { const r = await fetch(B + path, init); return { s: r.status, t: await r.text(), h: r.headers }; };

const admin = (await call('POST', '/api/auth/login', { username: 'admin', password: 'adminpass123' })).j.token;
await call('POST', '/api/users', { username: 'ann@example.com', password: 'annpass123', displayName: 'Ann' }, admin);
await call('POST', '/api/users', { username: 'bob@example.com', password: 'bobpass123', displayName: 'Bob' }, admin);
const ann = (await call('POST', '/api/auth/login', { username: 'ann@example.com', password: 'annpass123' })).j.token;
const bob = (await call('POST', '/api/auth/login', { username: 'bob@example.com', password: 'bobpass123' })).j.token;

// Public pages, no sign-in.
for (const p of ['/help', '/privacy', '/terms', '/cookies', '/accessibility', '/status']) {
  const r = await text(p);
  ok(r.s === 200 && /text\/html/.test(r.h.get('content-type')), `${p} answers without signing in`);
}
ok((await text('/status')).t.includes('tavvi.app/status'), 'status links to the network status');
ok((await text('/privacy')).t.includes('Version 1'), 'privacy shows the built-in copy before any is published');

// Contact form (public).
let r = await text('/contact', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Zed&email=zed%40example.com&message=Hello+there&t=' + encodeURIComponent(formStamp(Date.now() - 10000)) });
ok(r.s === 200 && r.t.includes('Thank you'), 'the contact form on /help sends a message');
r = await text('/contact', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=bad&message=x&t=' + encodeURIComponent(formStamp(Date.now() - 10000)) });
ok(r.s === 400, 'a bad email address is refused');
r = await text('/contact', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Bot&email=bot%40example.com&message=Buy+now' });
ok(r.s === 200 && r.t.includes('Thank you'), 'a form with no time stamp (a bot) gets the same thanks');
r = await call('GET', '/api/admin/messages', null, admin);
ok(r.j.messages.every((m) => m.email !== 'bot@example.com'), 'and nothing is kept');
r = await call('GET', '/api/admin/messages', null, admin);
ok(r.j.messages.length === 1 && r.j.messages[0].kind === 'contact' && r.j.messages[0].email === 'zed@example.com', 'the admin sees the contact message');
const msgId = r.j.messages[0].id;
ok((await call('GET', '/api/admin/messages', null, ann)).s === 403, 'only admins read messages');
r = await call('POST', '/api/contact', { message: 'From the app' }, ann);
ok(r.s === 200, 'signed in, the email comes from the account');
ok((await call('POST', '/api/admin/messages/' + msgId + '/status', { status: 'closed' }, admin)).s === 200, 'an admin closes a message');

// Report a problem, with the error the person just had.
await call('POST', '/api/errors', { message: 'Boom in the app', page: 'fuel' }, ann);
r = await call('POST', '/api/feedback', { kind: 'problem', text: 'It broke', page: 'fuel', version: '1.2.12' }, ann);
ok(r.s === 200 && r.j.errorId, 'a problem report carries the id of the error from the last 10 minutes');
ok((await call('POST', '/api/feedback', { kind: 'problem', text: 'ok' })).s === 401, 'reports need sign-in');
r = await call('GET', '/api/admin/messages', null, admin);
const prob = r.j.messages.find((m) => m.kind === 'problem');
ok(prob && prob.page === 'fuel' && prob.version === '1.2.12' && prob.errorId, 'the report keeps page, version and error id');

// ── The optional screenshot ──
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);
const shot = await call('POST', '/api/feedback', { kind: 'problem', text: 'See the picture', screenshot: png.toString('base64') }, ann);
ok(shot.s === 200 && (await call('GET', '/api/admin/messages', null, admin)).j.messages.find((m) => m.id === shot.j.id).hasScreenshot, 'a report can carry a screenshot');
const pic = await fetch(`${B}/api/admin/messages/${shot.j.id}/screenshot`, { headers: { authorization: `Bearer ${admin}` } });
ok(pic.headers.get('content-type') === 'image/png' && Buffer.from(await pic.arrayBuffer()).equals(png), 'an admin opens it');
ok((await call('GET', `/api/admin/messages/${shot.j.id}/screenshot`, null, ann)).s === 403, 'nobody else can');
ok((await call('POST', '/api/feedback', { kind: 'problem', text: 'x', screenshot: Buffer.from('<svg onload=alert(1)>').toString('base64') }, ann)).s === 400, 'something that is not a picture is refused');

// Ideas and "me too".
r = await call('POST', '/api/feedback', { kind: 'idea', text: 'Dark mode' }, ann);
const ideaId = r.j.id;
r = await call('GET', '/api/feedback/ideas', null, bob);
ok(r.j.ideas.length === 1 && r.j.ideas[0].meToo === 0 && !r.j.ideas[0].agreed, 'Bob sees the idea');
r = await call('POST', `/api/feedback/${ideaId}/me-too`, null, bob);
ok(r.j.meToo === 1, 'me too adds one');
r = await call('POST', `/api/feedback/${ideaId}/me-too`, null, bob);
ok(r.j.meToo === 1, 'a second me too from the same person adds nothing');
r = await call('POST', `/api/feedback/${ideaId}/me-too`, null, ann);
ok(r.j.meToo === 1, 'the author cannot add a me too to their own idea');

// Announcements.
ok((await call('POST', '/api/admin/announcements', { text: 'x' }, ann)).s === 403, 'only admins write announcements');
await call('POST', '/api/admin/announcements', { text: 'Maintenance on Sunday', level: 'warn' }, admin);
r = await call('GET', '/api/announcements');
ok(r.s === 200 && r.j.announcements.length === 1 && r.j.announcements[0].text === 'Maintenance on Sunday', 'an announcement shows without signing in');
await call('POST', '/api/admin/announcements', { text: 'Old news', until: '2020-01-01' }, admin);
ok((await call('GET', '/api/announcements')).j.announcements.length === 1, 'an announcement past its end date is hidden');
ok((await text('/status')).t.includes('Maintenance on Sunday'), 'announcements show on the status page');
const list = (await call('GET', '/api/admin/announcements', null, admin)).j.announcements;
for (const a of list) await call('DELETE', '/api/admin/announcements/' + a.id, null, admin);
ok((await call('GET', '/api/announcements')).j.announcements.length === 0, 'an announcement can be removed');

// Legal copy pushed by the Network Manager.
const doc = (kind, version, effective, important) => ({ kind, version, effective, important, html: `<p>Policy ${version}</p><script>x()</script>` });
ok((await call('PUT', '/api/hub/legal', { documents: [] })).s === 503, 'without the app key the hub is closed');
await call('PUT', '/api/admin/settings', { values: { TAVVI_APP_KEY: 'hubkey-test' } }, admin);
ok((await call('PUT', '/api/hub/legal', { documents: [doc('privacy', 'a', '2026-01-01')] })).s === 401, 'legal needs a signed call');
ok((await call('PUT', '/api/hub/legal', { documents: [doc('privacy', 'a', '2026-01-01')] }, 'hubkey-test')).s === 401, 'the key itself, unsigned, is refused');
const hub = (b) => {
  const at = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', 'hubkey-test').update(`${at}.PUT./api/hub/legal.${JSON.stringify(b)}`).digest('hex');
  return call('PUT', '/api/hub/legal', b, null, { 'x-tavvi-signature': `t=${at},v1=${v1}`, 'x-hub-actor': '{"sub":"owner","name":"Owner"}' });
};
ok((await hub({ documents: [{ kind: 'nope' }] })).s === 400, 'a bad document is refused');
r = await hub({ documents: [doc('privacy', '2026.01', '2026-01-01', false), doc('privacy', '2099.01', '2099-01-01', true), doc('terms', '2026.12', new Date().toISOString().slice(0, 10), true)] });
ok(r.s === 200 && r.j.saved === 3, 'the app saves the published copy');
let page = (await text('/privacy')).t;
ok(page.includes('Policy 2026.01') && !page.includes('Policy 2099.01') && !page.includes('<script>x'), 'a copy not yet in force is not shown, and scripts are removed');
ok((await text('/terms')).t.includes('Policy 2026.12'), 'a copy in force from today shows');
r = await call('GET', '/api/announcements');
ok(r.j.legalNotice?.kind === 'terms', 'an important change gives a notice');

// Download my data.
r = await call('GET', '/api/me/export', null, ann);
ok(r.s === 200 && r.j.account.username === 'ann@example.com' && Array.isArray(r.j.journeys) && r.j.messagesYouSent.length >= 2, 'Ann downloads her data, with the messages she sent');
ok(!JSON.stringify(r.j).includes('password_hash') && !JSON.stringify(r.j).includes('totp_secret'), 'the download holds no password hash or two-step secret');
ok((await call('GET', '/api/me/export')).s === 401, 'the download needs sign-in');

// Delete my account.
ok((await call('POST', '/api/me/delete', { password: 'wrong', confirm: 'DELETE' }, ann)).s === 400, 'deleting needs the right password');
ok((await call('POST', '/api/me/delete', { password: 'annpass123', confirm: 'no' }, ann)).s === 400, 'deleting needs DELETE typed');
ok((await call('POST', '/api/me/delete', { password: 'adminpass123', confirm: 'DELETE' }, admin)).s === 409, 'the only admin cannot delete themselves');
ok((await call('POST', '/api/me/delete', { password: 'annpass123', confirm: 'DELETE' }, ann)).s === 200, 'Ann deletes her account');
ok((await call('GET', '/api/auth/me', null, ann)).s === 401, 'her sign-in no longer works');
r = await call('GET', '/api/admin/messages', null, admin);
ok(r.j.messages.some((m) => m.kind === 'problem'), 'her report stays for the admin, unlinked from the account');

console.log(fails ? `\n${fails} support check(s) FAILED` : '\nAll support checks passed');
process.exit(fails ? 1 : 0);
