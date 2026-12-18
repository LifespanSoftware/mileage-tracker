// Passkeys (WebAuthn), done with Node's own crypto so there is nothing extra to install.
// Registration takes the public key the browser already extracted (getPublicKey, SPKI) and asks for no
// attestation, so there is no CBOR to read. Sign-in checks the signature over authenticatorData + hash(clientDataJSON).
import crypto from 'node:crypto';

const sha256 = (b) => crypto.createHash('sha256').update(b).digest();
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

/** COSE algorithms accepted: ES256, RS256, EdDSA. */
export const ALGORITHMS = [-7, -257, -8];

export class PasskeyError extends Error {}

function clientData(raw, type, challenge, allowedHost) {
  let data;
  try { data = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { throw new PasskeyError('That passkey answer was not readable'); }
  if (data.type !== type) throw new PasskeyError('That passkey answer was for something else');
  if (data.challenge !== challenge) throw new PasskeyError('That passkey request has expired. Try again.');
  let url;
  try { url = new URL(data.origin); } catch { throw new PasskeyError('The passkey came from an unknown address'); }
  const secure = url.protocol === 'https:' || url.hostname === 'localhost';
  if (!secure || url.hostname !== allowedHost) throw new PasskeyError('The passkey belongs to a different site address');
  return crypto.createHash('sha256').update(Buffer.from(raw, 'base64url')).digest();
}

function authData(b64, rpId, { needUv = true } = {}) {
  const buf = Buffer.from(b64 || '', 'base64url');
  if (buf.length < 37) throw new PasskeyError('That passkey answer was not readable');
  if (!buf.subarray(0, 32).equals(sha256(rpId))) throw new PasskeyError('The passkey belongs to a different site address');
  const flags = buf[32];
  if (!(flags & FLAG_UP)) throw new PasskeyError('The passkey was not confirmed on the device');
  if (needUv && !(flags & FLAG_UV)) throw new PasskeyError('The passkey needs your fingerprint, face or device PIN');
  return { buf, flags, counter: buf.readUInt32BE(33) };
}

/** Check a new passkey. Returns what to store. `passkey` is { id, clientDataJSON, authenticatorData, publicKey, algorithm } (base64url). */
export function verifyRegistration(passkey, { challenge, rpId }) {
  const p = passkey || {};
  clientData(p.clientDataJSON, 'webauthn.create', challenge, rpId);
  const a = authData(p.authenticatorData, rpId);
  if (!(a.flags & FLAG_AT)) throw new PasskeyError('That passkey answer had no key in it');
  const idLength = a.buf.readUInt16BE(53);
  const id = a.buf.subarray(55, 55 + idLength);
  if (!id.length || id.toString('base64url') !== p.id) throw new PasskeyError('That passkey answer did not match');
  if (!ALGORITHMS.includes(Number(p.algorithm))) throw new PasskeyError("This device's passkeys use a type this app doesn't support");
  let key;
  try { key = crypto.createPublicKey({ key: Buffer.from(p.publicKey, 'base64url'), format: 'der', type: 'spki' }); } catch { throw new PasskeyError('That passkey answer had no usable key'); }
  if (!['ec', 'rsa', 'ed25519'].includes(key.asymmetricKeyType)) throw new PasskeyError("This device's passkeys use a type this app doesn't support");
  return { credentialId: p.id, publicKey: key.export({ type: 'spki', format: 'der' }), counter: a.counter };
}

/** Check a sign-in answer against a stored passkey ({ public_key, counter }). Returns the new counter. */
export function verifyAssertion(passkey, stored, { challenge, rpId }) {
  const p = passkey || {};
  const hash = clientData(p.clientDataJSON, 'webauthn.get', challenge, rpId);
  const a = authData(p.authenticatorData, rpId);
  const key = crypto.createPublicKey({ key: stored.public_key, format: 'der', type: 'spki' });
  const signed = Buffer.concat([a.buf, hash]);
  const signature = Buffer.from(p.signature || '', 'base64url');
  let ok = false;
  try { ok = crypto.verify(key.asymmetricKeyType === 'ed25519' ? null : 'sha256', signed, key, signature); } catch { ok = false; }
  if (!ok) throw new PasskeyError("That passkey didn't check out");
  const before = Number(stored.counter);
  // Many passkeys always report 0. Otherwise the counter must go up, or the passkey may have been copied.
  if ((a.counter || before) && a.counter <= before) throw new PasskeyError('That passkey looks like a copy, so it was refused');
  return a.counter;
}

export const newChallenge = () => crypto.randomBytes(32).toString('base64url');
