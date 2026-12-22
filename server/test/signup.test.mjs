// Public sign-up against a running server (fresh database, ADMIN_PASSWORD=adminpass123, SMTP sink on SMTP_PORT, APP_URL set):
//   BASE=http://localhost:3000 node server/test/signup.test.mjs
import { startSmtpSink } from './smtp-sink.mjs';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-test';
const { formStamp } = await import('../src/botcheck.js');
const B = process.env.BASE || 'http://localhost:3000';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
async function call(method, path, body, token) {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
}
const page = async (path, init) => { const r = await fetch(B + path, { redirect: 'manual', ...init }); return { s: r.status, t: await r.text(), h: r.headers }; };
// Each request comes from its own address (the server trusts X-Forwarded-For here), so the per-address limit is tested on its own.
let n = 0;
const post = (path, fields, ip = `10.0.${Math.floor(++n / 250)}.${n % 250}`) => page(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip }, body: new URLSearchParams(fields).toString() });
const slow = () => formStamp(Date.now() - 10000);
const mail = await startSmtpSink(Number(process.env.SMTP_PORT));
const admin = (await call('POST', '/api/auth/login', { username: 'admin', password: 'adminpass123' })).j.token;
const setMode = (m) => call('PUT', '/api/admin/settings', { values: { SIGNUP_MODE: m } }, admin);

// Sign-up modes
let r = await page('/signup');
ok(r.s === 200 && /by invitation/.test(r.t) && !/name="password"/.test(r.t), 'by default (invite only) the sign-up page says accounts are by invitation');
r = await post('/signup', { email: 'x@example.com', password: 'longenough1', t: slow() });
ok(r.s === 403 && (await call('GET', '/api/users', null, admin)).j.users.every((u) => u.username !== 'x@example.com'), 'a sign-up in invite-only mode is refused and makes no account');
ok((await setMode('bogus')).s === 400, 'an unknown sign-up mode is refused');
ok((await call('GET', '/api/auth/options')).j.signup === false, 'sign-in offers no sign-up link while invite only');
ok((await setMode('open')).s === 200 && (await call('GET', '/api/auth/options')).j.signup === true, 'the admin can open sign-up');
r = await page('/signup');
ok(/name="password"/.test(r.t) && /name="website"/.test(r.t) && /name="t"/.test(r.t), 'the sign-up form has the hidden honeypot and time stamp');

// Bot protection: refused forms look like success and make nothing
const before = (await call('GET', '/api/users', null, admin)).j.users.length;
r = await post('/signup', { email: 'bot@example.com', password: 'longenough1', website: 'http://spam', t: slow() });
ok(r.s === 200 && /Check your email/.test(r.t), 'a filled honeypot gets the same page as a real sign-up');
r = await post('/signup', { email: 'fast@example.com', password: 'longenough1', t: formStamp() });
ok(r.s === 200 && /Check your email/.test(r.t), 'a form sent in under 3 seconds gets the same page');
r = await post('/signup', { email: 'none@example.com', password: 'longenough1' });
ok(r.s === 200 && (await call('GET', '/api/users', null, admin)).j.users.length === before && mail.count() === 0, 'nothing was created or emailed for any of them');
r = await post('/signup', { email: 'not-an-email', password: 'longenough1', t: slow() });
ok(r.s === 400 && /email address/.test(r.t), 'a real person with a bad address is told');
r = await post('/signup', { email: 'ok@example.com', password: 'short', t: slow() });
ok(r.s === 400 && /8 characters/.test(r.t), 'a short password is refused with a reason');

// A limit per address
let limited = null;
for (let i = 0; i < 7 && !limited; i++) { const x = await post('/signup', { email: `l${i}@example.com`, password: 'longenough1', t: formStamp() }, '9.9.9.9'); if (x.s === 429) limited = x; }
ok(limited && /Too many attempts/.test(limited.t), 'one address can only try so many sign-ups an hour');

// Sign-up, email confirmation, welcome
r = await post('/signup', { name: 'Sam', email: 'Sam@Example.com', password: 'sampass1234', reminder: '1', t: slow() });
ok(r.s === 200 && /Check your email/.test(r.t), 'a good sign-up is accepted');
const confirmMail = await mail.next();
ok(confirmMail.to === 'sam@example.com' && /Confirm your email address/.test(confirmMail.text) && /Content-Type: multipart\/alternative/i.test(confirmMail.raw), 'the confirmation email is branded, with text and html parts');
const token = /\/confirm\?token=([\w-]+)/.exec(confirmMail.text)[1];
r = await call('POST', '/api/auth/login', { username: 'sam@example.com', password: 'sampass1234' });
ok(r.s === 401 && /Confirm your email/.test(r.j.error), 'before confirming, the new account cannot sign in');
r = await call('POST', '/api/auth/forgot', { username: 'sam@example.com' });
ok(r.s === 200 && mail.count() === 0, 'and gets no password reset email');
r = await page(`/confirm?token=${token}`);
ok(r.s === 200 && /<form method="post"/.test(r.t), 'opening the link only shows a button (a mail scanner does not use it up)');
r = await post('/confirm', { token });
ok(r.s === 200 && /confirmed/.test(r.t), 'the button confirms the address');
const welcome = await mail.next();
ok(welcome.to === 'sam@example.com' && /Welcome to Mileage Tracker/.test(welcome.text) && /Rates/.test(welcome.text), 'a welcome email says what to do first');
r = await post('/confirm', { token });
ok(r.s === 400, 'the link works once');
r = await call('POST', '/api/auth/login', { username: 'sam@example.com', password: 'sampass1234' });
ok(r.s === 200 && r.j.token, 'after confirming, the new account signs in');
const sam = r.j.token;
r = await post('/signup', { email: 'sam@example.com', password: 'another-pass1', t: slow() });
ok(r.s === 200 && /Check your email/.test(r.t) && mail.count() === 0, 'signing up again with the same address looks the same and changes nothing');
r = await call('POST', '/api/auth/login', { username: 'sam@example.com', password: 'another-pass1' });
ok(r.s === 401, "the second sign-up did not change Sam's password");

// Email preferences and one-click unsubscribe
r = await call('GET', '/api/me/email-prefs', null, sam);
ok(r.j.kinds[0].kind === 'reminder' && r.j.kinds[0].on === true, 'the reminder chosen at sign-up is on');
r = await call('PUT', '/api/me/email-prefs', { reminder: false }, sam);
ok(r.j.kinds[0].on === false, 'a person can switch it off');
await call('PUT', '/api/me/email-prefs', { reminder: true }, sam);
const { default: pg } = await import('pg');
const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const samRow = (await db.query("SELECT id FROM users WHERE username='sam@example.com'")).rows[0];
await db.query("INSERT INTO trips (id, user_id, trip_date, miles, client_updated_at) VALUES (gen_random_uuid(), $1, '2026-11-10', 12, now())", [samRow.id]);
process.env.SMTP_HOST = '127.0.0.1'; process.env.APP_URL = B;
const { useDatabase } = await import('../src/db.js');
useDatabase({ url: process.env.DATABASE_URL });
const { sendReminders } = await import('../src/signup.js');
ok(/1 reminder/.test(await sendReminders(new Date('2026-12-02T09:00:00Z'))), 'the monthly reminder goes to someone who switched it on and logged journeys');
const rem = await mail.next();
ok(/Time to make your mileage claim/.test(rem.text) && /List-Unsubscribe:\s*<[^>]*\/unsubscribe\?/.test(rem.raw) && /List-Unsubscribe-Post: List-Unsubscribe=One-Click/.test(rem.raw), 'it carries List-Unsubscribe and the one-click header');
ok(/nothing to send/i.test(await sendReminders(new Date('2026-12-03T09:00:00Z'))), 'and only once a month');
// From the header (headers are never quoted-printable, so the sink's decoding can't mangle the link).
const unsub = new URL(/List-Unsubscribe:\s*<([^>]+)>/.exec(rem.raw)[1]).pathname + new URL(/List-Unsubscribe:\s*<([^>]+)>/.exec(rem.raw)[1]).search;
r = await page(unsub);
ok(r.s === 200 && /<form method="post"/.test(r.t), 'the unsubscribe link asks first');
r = await post(unsub, { 'List-Unsubscribe': 'One-Click' });
ok(r.s === 200 && /unsubscribed/.test(r.t) && (await call('GET', '/api/me/email-prefs', null, sam)).j.kinds[0].on === false, 'one click switches it off, with no sign-in');
r = await page(unsub.replace(/s=./, 's=x'));
ok(r.s === 400, 'a tampered unsubscribe link is refused');

// Open with approval
ok((await setMode('approval')).s === 200, 'the admin chooses open with approval');
await post('/signup', { name: 'Pat', email: 'pat@example.com', password: 'patpass1234', t: slow() });
const patMail = await mail.next();
await post('/confirm', { token: /token=([\w-]+)/.exec(patMail.text)[1] });
const notice = mail.count() ? await mail.next() : null;
r = await call('POST', '/api/auth/login', { username: 'pat@example.com', password: 'patpass1234' });
ok(r.s === 401 && /not approved/.test(r.j.error), 'a confirmed account still waits for approval');
const pat = (await call('GET', '/api/users', null, admin)).j.users.find((u) => u.username === 'pat@example.com');
ok(pat.pendingApproval === true && (await call('POST', `/api/users/${pat.id}/approve`, {}, sam)).s === 403, 'the admin sees who is waiting; others cannot approve');
ok((await call('POST', `/api/users/${pat.id}/approve`, {}, admin)).s === 200, 'the admin approves');
const got = [];
while (mail.count()) got.push(await mail.next());
for (let i = 0; i < 2 && got.length < 2; i++) got.push(await mail.next().catch(() => null));
ok(got.some((m) => m && /approved/.test(m.text)) && got.some((m) => m && /Welcome/.test(m.text)), 'Pat gets an approval email and the welcome email');
ok((await call('POST', '/api/auth/login', { username: 'pat@example.com', password: 'patpass1234' })).s === 200, 'Pat can sign in now');
void notice;

// Closed
ok((await setMode('closed')).s === 200, 'the admin closes sign-up');
r = await post('/signup', { email: 'late@example.com', password: 'longenough1', t: slow() });
ok(r.s === 403 && /not being made/.test((await page('/signup')).t), 'a closed site takes no sign-ups');

// Landing page
r = await page('/welcome');
ok(r.s === 200 && /<h1>Mileage Tracker<\/h1>/.test(r.t) && /href="\/signup"/.test(r.t) && /welcome-log\.png/.test(r.t) && /How it works/.test(r.t) && /Questions and answers/.test(r.t), 'the landing page says what it does, has pictures, steps, questions and a sign-up button');
ok(!r.h.get('x-robots-tag') && /content="index, follow"/.test(r.t) && (r.t.match(/<h1/g) || []).length === 1, 'the landing page may be found by search engines and has one heading');
ok(/Allow: \/welcome/.test((await page('/robots.txt')).t), 'robots.txt lets search engines in to the landing page only');

// Real 404s and security headers
r = await page('/no/such/page');
ok(r.s === 404 && /text\/html/.test(r.h.get('content-type')) && /Page not found/.test(r.t) && /noindex/.test(r.t), 'an unknown address is a friendly page with status 404');
ok((await page('/api/nothing-here')).s === 404 && (await page('/assets/missing.js')).s === 404, 'unknown API and file addresses are 404 too');
const h = (await page('/help')).h;
const hsts = /max-age=(\d+)/.exec(h.get('strict-transport-security') || '');
ok(hsts && Number(hsts[1]) >= 31536000, 'HSTS lasts at least a year');
ok(h.get('permissions-policy') && h.get('referrer-policy') && h.get('x-content-type-options') === 'nosniff' && /frame-ancestors 'none'/.test(h.get('content-security-policy')), 'Permissions-Policy, Referrer-Policy, nosniff and frame-ancestors are sent');
ok(/script-src[^;]*https:\/\/cdn\.tavvi\.app/.test(h.get('content-security-policy')) && /connect-src[^;]*https:\/\/api\.tavvi\.app/.test(h.get('content-security-policy')), 'the security policy lets the bank\'s ALTCHA widget load');

// Footer
for (const p of ['/help', '/privacy', '/terms', '/cookies', '/status', '/welcome', '/signup', '/no/such/page']) {
  const t = (await page(p)).t;
  ok(/Lifespan Software/.test(t) && ['/privacy', '/terms', '/cookies', '/help#contact', '/help', '/status'].every((l) => t.includes(`href="${l}"`)) && /Version \d+\.\d+\.\d+/.test(t), `${p} has the footer`);
}

// Branded emails: the reset email
await call('PUT', '/api/admin/settings', { values: { SMTP_FROM: 'Mileage <mileage@example.com>' } }, admin);
await call('POST', '/api/auth/forgot', { username: 'sam@example.com' });
const reset = await mail.next();
ok(/multipart\/alternative/i.test(reset.raw) && /Sent by Lifespan Software/.test(reset.text) && /#reset\?token=/.test(reset.text), 'the reset email uses the same template');
// Email authentication
r = await call('GET', '/api/admin/email-auth', null, admin);
ok(r.s === 200 && r.j.domain === 'example.com' && Array.isArray(r.j.checks), 'the admin can check SPF, DKIM and DMARC for the From address');
ok((await call('GET', '/api/admin/email-auth', null, sam)).s === 403, 'only admins can');

await db.end();
await mail.close();
console.log(fails ? `\n${fails} sign-up check(s) FAILED` : '\nAll sign-up checks passed');
process.exit(fails ? 1 : 0);
