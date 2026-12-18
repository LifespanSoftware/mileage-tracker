// Passkeys in the browser (WebAuthn). Binary values travel as base64url text.
export const toB64 = (buf) => {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const fromB64 = (text) => {
  const s = atob(String(text).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0)).buffer;
};

export const passkeysSupported = () => typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials;

/** What the server sends for a new passkey, turned into what navigator.credentials.create wants. */
export function creationOptions(o) {
  return {
    ...o,
    challenge: fromB64(o.challenge),
    user: { ...o.user, id: fromB64(o.user.id) },
    excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: fromB64(c.id) })),
  };
}

/** The same for signing in. */
export function requestOptions(o) {
  return { ...o, challenge: fromB64(o.challenge), allowCredentials: (o.allowCredentials || []).map((c) => ({ ...c, id: fromB64(c.id) })) };
}

/** Ask the device to make a passkey. Resolves with what the server checks. */
export async function createPasskey(options) {
  const cred = await navigator.credentials.create({ publicKey: creationOptions(options) });
  const r = cred.response;
  return {
    id: cred.id,
    clientDataJSON: toB64(r.clientDataJSON),
    authenticatorData: toB64(r.getAuthenticatorData()),
    publicKey: toB64(r.getPublicKey()),
    algorithm: r.getPublicKeyAlgorithm(),
  };
}

/** Ask the device to sign in with a passkey. */
export async function usePasskey(options) {
  const cred = await navigator.credentials.get({ publicKey: requestOptions(options) });
  const r = cred.response;
  return { id: cred.id, clientDataJSON: toB64(r.clientDataJSON), authenticatorData: toB64(r.authenticatorData), signature: toB64(r.signature) };
}

/** A readable message for what the browser throws when someone cancels or the device can't do it. */
export function passkeyErrorText(e) {
  if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return 'The passkey was cancelled or timed out.';
  if (e?.name === 'InvalidStateError') return 'This device already has a passkey for this account.';
  return e?.message || "Couldn't use a passkey on this device.";
}
