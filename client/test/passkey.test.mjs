import assert from 'node:assert/strict';
import { toB64, fromB64, creationOptions, requestOptions, passkeyErrorText } from '../src/passkey.js';

const bytes = Uint8Array.from([0, 1, 250, 251, 252, 253, 254, 255]);
assert.match(toB64(bytes), /^[A-Za-z0-9_-]+$/, 'base64url has no + / or =');
assert.deepEqual([...new Uint8Array(fromB64(toB64(bytes)))], [...bytes], 'round trip');
assert.equal(toB64(new Uint8Array(0)), '');

const c = creationOptions({ challenge: toB64(bytes), user: { id: toB64(bytes), name: 'jo' }, excludeCredentials: [{ type: 'public-key', id: toB64(bytes) }] });
assert.ok(c.challenge instanceof ArrayBuffer && c.user.id instanceof ArrayBuffer && c.excludeCredentials[0].id instanceof ArrayBuffer);
assert.equal(c.user.name, 'jo');
const r = requestOptions({ challenge: toB64(bytes), rpId: 'x.test', allowCredentials: [{ type: 'public-key', id: toB64(bytes) }] });
assert.ok(r.challenge instanceof ArrayBuffer && r.allowCredentials[0].id instanceof ArrayBuffer);
assert.equal(r.rpId, 'x.test');
assert.deepEqual(requestOptions({ challenge: '' }).allowCredentials, []);

assert.match(passkeyErrorText({ name: 'NotAllowedError' }), /cancelled/);
assert.match(passkeyErrorText({ name: 'InvalidStateError' }), /already/);
console.log('Passkey tests passed');
