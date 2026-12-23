// Tests for password reset by email, two-step sign-in, the activity log and rate limits.
// Start the server on an EMPTY database with ADMIN_PASSWORD set, ADMIN_USERNAME unset, APP_URL set and
// SMTP_HOST=127.0.0.1 SMTP_PORT=<port> (this test listens there), then:
//   BASE=http://localhost:3000 ADMIN_PASSWORD=... SMTP_PORT=... node server/test/security.test.mjs
import { startSmtpSink } from './smtp-sink.mjs';
import crypto from 'node:crypto';
import { codeAt, currentStep } from '../src/totp.js';
import pg from 'pg';

const B = process.env.BASE || 'http://localhost:3000';
// Without an app key, so the forms need no bank: the activity log is read from the database.
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const activity = async () => (await db.query('SELECT * FROM audit_log ORDER BY id DESC LIMIT 100')).rows;
const PW = process.env.ADMIN_PASSWORD;
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
// Sign-in is limited to 20 attempts per address, so each section signs in from its own address
// (the suite runs with TRUST_PROXY=true). Only the last section is about the limit itself.
let from = '198.51.100.1';
async function call(method, path, body, token) {
  const r = await fetch(B + path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': from, ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
}
const login = (username, password, code) => call('POST', '/api/auth/login', { username, password, code });
const mail = await startSmtpSink(Number(process.env.SMTP_PORT));
const noMail = () => mail.next(700).then(() => false, () => true);

ok((await call('GET', '/api/auth/options')).j.passwordReset === true, 'sign-in screen is told password reset is available');
const admin = (await login('admin@example.com', PW)).j.token;
await call('POST', '/api/users', { username: 'dave', password: 'davepass1' }, admin);
await call('POST', '/api/users', { username: 'jo@example.com', password: 'jopass123' }, admin);

// ── Password reset by email ──
let message;
let r = await call('POST', '/api/auth/forgot', { username: 'nobody@example.com' });
ok(r.s === 200 && r.j.ok && (await noMail()), 'unknown account: same reply, no email');
r = await call('POST', '/api/auth/forgot', { username: 'dave' });
ok(r.s === 200 && (await noMail()), 'account without an email address: same reply, no email');
const daveId = (await call('GET', '/api/users', null, admin)).j.users.find((u) => u.username === 'dave').id;
ok((await call('PATCH', `/api/users/${daveId}`, { email: 'not an email' }, admin)).s === 400, 'a saved email has to look like one');
r = await call('PATCH', `/api/users/${daveId}`, { email: 'Dave.Home@Example.com' }, admin);
ok(r.s === 200 && r.j.user.email === 'dave.home@example.com', 'admin saves an email address for a plain username');
r = await call('POST', '/api/auth/forgot', { username: 'dave' });
message = await mail.next();
ok(r.s === 200 && message.to === 'dave.home@example.com' && /#reset\?token=/.test(message.text), 'reset link goes to the saved email address');
await call('PATCH', `/api/users/${daveId}`, { email: '' }, admin);
r = await call('POST', '/api/auth/forgot', { username: 'dave' });
ok(r.s === 200 && (await noMail()), 'no email once it is removed');
r = await call('POST', '/api/auth/forgot', { username: 'Jo@Example.com' });
message = await mail.next();
const link = /http:\/\/\S+#reset\?token=([\w-]+)/.exec(message.text);
ok(r.s === 200 && message.to === 'jo@example.com' && link && link[0].startsWith(process.env.APP_URL || B), 'reset link emailed to the account');
const token = link[1];
ok((await call('POST', '/api/auth/reset', { token: 'wrong', newPassword: 'brand-new-pass' })).s === 400, 'made-up token refused');
ok((await call('POST', '/api/auth/reset', { token, newPassword: 'short' })).s === 400, 'new password still has to be long enough');
const joOld = (await login('jo@example.com', 'jopass123')).j.token;
r = await call('POST', '/api/auth/reset', { token, newPassword: 'brand-new-pass' });
ok(r.s === 200, 'password reset with the emailed link');
ok((await login('jo@example.com', 'jopass123')).s === 401, 'old password no longer works');
ok((await call('GET', '/api/auth/me', null, joOld)).s === 401, 'devices signed in before the reset are signed out');
r = await login('jo@example.com', 'brand-new-pass');
ok(r.s === 200 && r.j.user.mustChangePassword === false, 'new password works');
let jo = r.j.token;
ok((await call('POST', '/api/auth/reset', { token, newPassword: 'another-pass-1' })).s === 400, 'a link works only once');

let sent = 0;
for (let i = 0; i < 4; i++) {
  await call('POST', '/api/auth/forgot', { username: 'jo@example.com' });
  if (!(await noMail())) sent++;
}
ok(sent === 2, 'at most three reset emails an hour per account');

// ── Two-step sign-in ──
from = '198.51.100.2';
r = await call('POST', '/api/auth/2fa/setup', {}, jo);
const secret = r.j.secret;
ok(r.s === 200 && /^[A-Z2-7]{32}$/.test(secret) && r.j.uri.startsWith('otpauth://totp/') && r.j.uri.includes(secret), 'setup returns a secret for the authenticator app');
ok((await login('jo@example.com', 'brand-new-pass')).s === 200, 'nothing changes at sign-in until setup is confirmed');
ok((await call('POST', '/api/auth/2fa/enable', { code: '000000' }, jo)).s === 400, 'wrong code does not turn it on');
const step = currentStep();
r = await call('POST', '/api/auth/2fa/enable', { code: codeAt(secret, step) }, jo);
const codes = r.j.recoveryCodes;
ok(r.s === 200 && r.j.user.twoFactor === true && codes.length === 10 && /^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/.test(codes[0]), 'right code turns it on and gives recovery codes');
r = await login('jo@example.com', 'brand-new-pass');
ok(r.s === 401 && r.j.twoFactorRequired === true && !r.j.token, 'password alone no longer signs in');
ok((await login('jo@example.com', 'wrong-password', codeAt(secret, step + 1))).j.twoFactorRequired !== true, 'a wrong password is not told about two-step sign-in');
ok((await login('jo@example.com', 'brand-new-pass', '123456')).s === 401, 'wrong code refused');
ok((await login('jo@example.com', 'brand-new-pass', codeAt(secret, step))).s === 401, 'a code that was already used is refused');
r = await login('jo@example.com', 'brand-new-pass', codeAt(secret, step + 1));
ok(r.s === 200 && r.j.token, 'password and a fresh code sign in');
r = await login('jo@example.com', 'brand-new-pass', codes[3].toUpperCase());
ok(r.s === 200, 'a recovery code signs in');
jo = r.j.token;
ok((await login('jo@example.com', 'brand-new-pass', codes[3])).s === 401, 'each recovery code works once');
ok((await call('POST', '/api/auth/2fa/disable', { password: 'nope' }, jo)).s === 400, 'turning it off needs the password');
r = await call('POST', '/api/auth/2fa/disable', { password: 'brand-new-pass' }, jo);
ok(r.s === 200 && r.j.user.twoFactor === false && (await login('jo@example.com', 'brand-new-pass')).s === 200, 'turned off: password alone signs in again');

// Ten wrong codes lock code entry for that account, even for the right code.
const dave = (await login('dave', 'davepass1')).j.token;
const daveSecret = (await call('POST', '/api/auth/2fa/setup', {}, dave)).j.secret;
for (let i = 0; i < 10; i++) await call('POST', '/api/auth/2fa/enable', { code: '000000' }, dave);
ok((await call('POST', '/api/auth/2fa/enable', { code: codeAt(daveSecret, currentStep()) }, dave)).s === 429, 'code guessing is cut off after ten wrong tries');

// An admin can turn it off for someone who has lost their phone.
const joSecret = (await call('POST', '/api/auth/2fa/setup', {}, jo)).j.secret;
await call('POST', '/api/auth/2fa/enable', { code: codeAt(joSecret, currentStep()) }, jo);
const users = (await call('GET', '/api/users', null, admin)).j.users;
const joRow = users.find((u) => u.username === 'jo@example.com');
ok(joRow.twoFactor === true && !('totpSecret' in joRow) && !JSON.stringify(users).includes(joSecret), 'admins see who has it on, never the secret');
// ── Passkeys ──
from = '198.51.100.3';
const sha = (b) => crypto.createHash('sha256').update(b).digest();
const b64 = (b) => Buffer.from(b).toString('base64url');
const pk = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const credId = crypto.randomBytes(16);
r = await call('POST', '/api/auth/passkeys/options', {}, dave);
ok(r.s === 400, 'passkeys need two-step sign-in to be on first');
const opts = (await call('POST', '/api/auth/passkeys/options', {}, jo)).j;
const rpId = opts.rp.id;
const originOf = `https://${rpId}`;
const authData = (flags, counter, attested) => {
  const head = Buffer.concat([sha(rpId), Buffer.from([flags]), Buffer.alloc(4)]);
  head.writeUInt32BE(counter, 33);
  if (!attested) return head;
  const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
  return Buffer.concat([head, Buffer.alloc(16), len, credId, Buffer.from([0xa0])]);
};
const created = (challenge, name) => ({ name, passkey: {
  id: b64(credId), clientDataJSON: b64(JSON.stringify({ type: 'webauthn.create', challenge, origin: originOf })),
  authenticatorData: b64(authData(0x45, 0, true)), publicKey: b64(pk.publicKey.export({ type: 'spki', format: 'der' })), algorithm: -7 } });
ok((await call('POST', '/api/auth/passkeys', created('not-a-real-challenge', 'x'), jo)).s === 400, 'a passkey with an unknown challenge is refused');
r = await call('POST', '/api/auth/passkeys', created(opts.challenge, 'Test phone'), jo);
ok(r.s === 200 && r.j.name === 'Test phone', 'a passkey is added');
ok((await call('POST', '/api/auth/passkeys', created(opts.challenge, 'again'), jo)).s === 400, 'a challenge works once');
ok((await call('GET', '/api/auth/passkeys', null, jo)).j.passkeys.length === 1, 'the passkey is listed');
const passkeyId = r.j.id;
r = await login('jo@example.com', 'brand-new-pass');
const offer = r.j.passkey;
ok(r.s === 401 && r.j.twoFactorRequired && offer?.challenge && offer.rpId === rpId && offer.allowCredentials[0].id === b64(credId), 'sign-in offers the passkey');
const signIn = async (challenge, counter, key = pk.privateKey) => {
  const cd = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: originOf }));
  const ad = authData(0x05, counter, false);
  return { id: b64(credId), clientDataJSON: b64(cd), authenticatorData: b64(ad), signature: b64(crypto.sign('sha256', Buffer.concat([ad, sha(cd)]), key)) };
};
const withPasskey = (passkey) => call('POST', '/api/auth/login', { username: 'jo@example.com', password: 'brand-new-pass', passkey });
ok((await withPasskey(await signIn(offer.challenge, 1, crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey))).s === 401, 'a passkey signed with another key is refused');
const offer2 = (await login('jo@example.com', 'brand-new-pass')).j.passkey;
const good = await signIn(offer2.challenge, 1);
r = await withPasskey(good);
ok(r.s === 200 && r.j.token, 'password and passkey sign in');
ok((await withPasskey(good)).s === 401, 'the same passkey answer cannot be used twice');
ok((await call('GET', '/api/auth/passkeys', null, r.j.token)).j.passkeys[0].lastUsedAt, 'the passkey records when it was last used');
ok((await call('DELETE', '/api/auth/passkeys/' + passkeyId, { password: 'nope' }, jo)).s === 400, 'removing a passkey needs the password');
ok((await call('DELETE', '/api/auth/passkeys/' + passkeyId, { password: 'brand-new-pass' }, jo)).s === 200, 'a passkey is removed');
ok(!(await login('jo@example.com', 'brand-new-pass')).j.passkey, 'with no passkeys, sign-in only asks for a code');
// An admin turning two-step off takes the passkeys with it.
const opts2 = (await call('POST', '/api/auth/passkeys/options', {}, jo)).j;
await call('POST', '/api/auth/passkeys', created(opts2.challenge, 'Second'), jo);

r = await call('PATCH', '/api/users/' + joRow.id, { resetTwoFactor: true }, admin);
ok(r.j.user.twoFactor === false && (await login('jo@example.com', 'brand-new-pass')).s === 200, 'admin turns two-step sign-in off for a user');
ok((await call('GET', '/api/auth/passkeys', null, jo)).j.passkeys.length === 0, 'and the passkeys go with it');

// ── Activity log ──
from = '198.51.100.4';
await call('DELETE', '/api/users/' + users.find((u) => u.username === 'dave').id, null, admin);
const entries = await activity();
const actions = entries.map((e) => `${e.action} ${e.target}`);
const has = (a) => actions.includes(a);
ok(has('user.create dave') && has('user.create jo@example.com') && has('user.delete dave'), 'user creation and deletion are logged');
ok(has('auth.password_reset_request jo@example.com') && has('auth.password_reset jo@example.com'), 'password resets are logged');
ok(has('auth.2fa_enable jo@example.com') && has('auth.2fa_disable jo@example.com') && has('auth.recovery_code_used jo@example.com'), 'two-step changes are logged');
const reset = entries.find((e) => e.action === 'user.update');
ok(reset && reset.actor === 'admin@example.com' && reset.target === 'jo@example.com' && reset.detail.changes.includes('two-step sign-in turned off') && reset.ip, 'admin changes say who did what to whom, and from where');
ok(entries[0].action === 'user.delete', 'the newest is the deletion');
ok(!JSON.stringify(entries).includes(token) && !JSON.stringify(entries).includes('brand-new-pass'), 'no secrets in the log');

// The log survives a restore of an older backup.
r = await call('POST', '/api/backups', {}, admin);
const backup = (await call('GET', '/api/backups', null, admin)).j.backups.find((b) => b.status === 'ok');
await call('POST', '/api/users', { username: 'after-backup', password: 'whatever-1' }, admin);
r = await call('POST', `/api/backups/${backup.id}/restore`, { confirm: 'RESTORE' }, admin);
const after = (await activity()).map((e) => `${e.action} ${e.target}`);
ok(r.s === 200 && after[0].startsWith('backup.restore ') && after.includes('user.create after-backup') && after.includes('backup.create ' + backup.filename),
  'restoring a backup keeps the activity log and records the restore');

// ── Sign-in attempts are limited per address, counted in the database ──
from = '198.51.100.5';
let blockedAt = 0;
for (let i = 1; i <= 25 && !blockedAt; i++) if ((await login('admin@example.com', 'wrong-password')).s === 429) blockedAt = i;
ok(blockedAt > 0, 'too many sign-in attempts from one address are refused');
ok((await login('admin@example.com', PW)).s === 429, 'even with the right password, until the window passes');

await db.end();
await mail.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exitCode = fails ? 1 : 0;
