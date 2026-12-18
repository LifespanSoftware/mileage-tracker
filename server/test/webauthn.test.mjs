import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyRegistration, verifyAssertion, PasskeyError } from '../src/webauthn.js';

const rpId = 'mileage.example.com';
const origin = `https://${rpId}`;
const sha = (b) => crypto.createHash('sha256').update(b).digest();
const b64 = (b) => Buffer.from(b).toString('base64url');
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const spki = publicKey.export({ type: 'spki', format: 'der' });
const credId = crypto.randomBytes(16);

function clientData(type, challenge, o = origin) {
  return Buffer.from(JSON.stringify({ type, challenge, origin: o, crossOrigin: false }));
}
function authData({ flags = 0x05, counter = 0, attested = false, id = credId, rp = rpId } = {}) {
  const head = Buffer.concat([sha(rp), Buffer.from([flags | (attested ? 0x40 : 0)]), Buffer.alloc(4)]);
  head.writeUInt32BE(counter, 33);
  if (!attested) return head;
  const len = Buffer.alloc(2);
  len.writeUInt16BE(id.length);
  return Buffer.concat([head, Buffer.alloc(16), len, id, Buffer.from([0xa0])]);
}
const registration = (over = {}) => ({
  id: b64(credId), clientDataJSON: b64(clientData('webauthn.create', 'abc')), authenticatorData: b64(authData({ attested: true })),
  publicKey: b64(spki), algorithm: -7, ...over,
});
const fails = (fn, re) => assert.throws(fn, (e) => e instanceof PasskeyError && re.test(e.message));

// Registration
const made = verifyRegistration(registration(), { challenge: 'abc', rpId });
assert.equal(made.credentialId, b64(credId));
assert.ok(made.publicKey.equals(spki));
fails(() => verifyRegistration(registration(), { challenge: 'other', rpId }), /expired/);
fails(() => verifyRegistration(registration(), { challenge: 'abc', rpId: 'evil.example.com' }), /different site/);
fails(() => verifyRegistration(registration({ clientDataJSON: b64(clientData('webauthn.create', 'abc', 'https://evil.example.com')) }), { challenge: 'abc', rpId }), /different site/);
fails(() => verifyRegistration(registration({ clientDataJSON: b64(clientData('webauthn.get', 'abc')) }), { challenge: 'abc', rpId }), /something else/);
fails(() => verifyRegistration(registration({ authenticatorData: b64(authData({ flags: 0x01, attested: true })) }), { challenge: 'abc', rpId }), /fingerprint/);
fails(() => verifyRegistration(registration({ authenticatorData: b64(authData()) }), { challenge: 'abc', rpId }), /no key/);
fails(() => verifyRegistration(registration({ id: b64(crypto.randomBytes(16)) }), { challenge: 'abc', rpId }), /did not match/);
fails(() => verifyRegistration(registration({ algorithm: -36 }), { challenge: 'abc', rpId }), /type/);
fails(() => verifyRegistration(registration({ publicKey: b64('junk') }), { challenge: 'abc', rpId }), /usable key/);

// Sign-in
const stored = { public_key: made.publicKey, counter: 0 };
function assertion({ challenge = 'xyz', counter = 0, flags = 0x05, o = origin, key = privateKey } = {}) {
  const cd = clientData('webauthn.get', challenge, o);
  const ad = authData({ flags, counter });
  const signature = crypto.sign('sha256', Buffer.concat([ad, sha(cd)]), key);
  return { id: b64(credId), clientDataJSON: b64(cd), authenticatorData: b64(ad), signature: b64(signature) };
}
assert.equal(verifyAssertion(assertion(), stored, { challenge: 'xyz', rpId }), 0);
assert.equal(verifyAssertion(assertion({ counter: 5 }), { ...stored, counter: 4 }, { challenge: 'xyz', rpId }), 5);
fails(() => verifyAssertion(assertion({ counter: 4 }), { ...stored, counter: 4 }, { challenge: 'xyz', rpId }), /copy/);
fails(() => verifyAssertion(assertion({ counter: 0 }), { ...stored, counter: 4 }, { challenge: 'xyz', rpId }), /copy/);
fails(() => verifyAssertion(assertion({ key: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey }), stored, { challenge: 'xyz', rpId }), /check out/);
fails(() => verifyAssertion(assertion(), stored, { challenge: 'nope', rpId }), /expired/);
fails(() => verifyAssertion(assertion({ o: 'https://evil.example.com' }), stored, { challenge: 'xyz', rpId }), /different site/);
fails(() => verifyAssertion(assertion({ flags: 0x01 }), stored, { challenge: 'xyz', rpId }), /fingerprint/);
fails(() => verifyAssertion({ ...assertion(), signature: '' }, stored, { challenge: 'xyz', rpId }), /check out/);
const tampered = assertion();
fails(() => verifyAssertion({ ...tampered, authenticatorData: b64(authData({ counter: 9 })) }, stored, { challenge: 'xyz', rpId }), /check out/);

// RS256 and Ed25519 keys work too
for (const [type, opts, alg] of [['rsa', { modulusLength: 2048 }, 'sha256'], ['ed25519', {}, null]]) {
  const kp = crypto.generateKeyPairSync(type, opts);
  const rec = { public_key: kp.publicKey.export({ type: 'spki', format: 'der' }), counter: 0 };
  const cd = clientData('webauthn.get', 'k');
  const ad = authData();
  const sig = crypto.sign(alg, Buffer.concat([ad, sha(cd)]), kp.privateKey);
  assert.equal(verifyAssertion({ clientDataJSON: b64(cd), authenticatorData: b64(ad), signature: b64(sig) }, rec, { challenge: 'k', rpId }), 0);
}
// localhost over http is allowed for development
{
  const cd = clientData('webauthn.get', 'l', 'http://localhost:3000');
  const ad = authData({ rp: 'localhost' });
  const sig = crypto.sign('sha256', Buffer.concat([ad, sha(cd)]), privateKey);
  assert.equal(verifyAssertion({ clientDataJSON: b64(cd), authenticatorData: b64(ad), signature: b64(sig) }, stored, { challenge: 'l', rpId: 'localhost' }), 0);
  fails(() => verifyAssertion({ clientDataJSON: b64(clientData('webauthn.get', 'l', 'http://mileage.example.com')), authenticatorData: b64(authData()), signature: b64(sig) }, stored, { challenge: 'l', rpId }), /different site/);
}
console.log('WebAuthn tests passed');
