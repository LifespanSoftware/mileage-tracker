// One address and one key for everything the app gets from the Tavvi.app network (knowledge-bank TAVVI_API.md):
// TAVVI_API_URL (https://api.tavvi.app) and TAVVI_APP_KEY (Network Manager, Apps, Mileage Tracker, App key), set on
// Site settings or in the environment.
//  - The app calls {TAVVI_API_URL}/v1/... with `Authorization: Bearer {app key}`.
//  - The bank calls the app's /api/hub signed with the same key: X-Tavvi-Signature (hub.js checks it).
//  - Sign in with Tavvi.app uses it as the client secret (tavvi.js).
import { setting } from './settings.js';

export const DEFAULT_API_URL = 'https://api.tavvi.app';

/** The name this app has in Network Manager, Apps: its client id, and `app` on the events it sends. */
export const clientId = () => (setting('TAVVI_CLIENT_ID') || '').trim() || 'mileage';
export const appKey = () => (setting('TAVVI_APP_KEY') || '').trim();
export const apiUrl = () => ((setting('TAVVI_API_URL') || '').trim() || DEFAULT_API_URL).replace(/\/+$/, '').replace(/\/v1$/, '');

export class TavviApiError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

/** A call to {TAVVI_API_URL}/v1{path}. Returns the JSON, or throws TavviApiError with the bank's own words when it gave any. */
export async function tavviApi(path, { method, body, form, timeoutMs = 10000 } = {}) {
  const key = appKey();
  if (!key) throw new TavviApiError('Add the Tavvi.app app key on Site settings first', 503);
  let res;
  try {
    res = await fetch(`${apiUrl()}/v1${path}`, {
      method: method || (body === undefined && !form ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${key}`, accept: 'application/json', 'x-hub-version': '1',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: form || (body === undefined ? undefined : JSON.stringify(body)),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new TavviApiError(`Couldn't reach ${apiUrl()}: ${e.name === 'TimeoutError' ? 'no answer in time' : e.cause?.code || e.cause?.message || e.message}`, 503);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new TavviApiError(res.status === 401 ? "Tavvi.app didn't accept the app key" : (typeof data?.error === 'string' && data.error) || `Tavvi.app answered HTTP ${res.status}`, res.status);
  }
  return data;
}

const FEATURE_NAMES = { signin: 'Sign-in', ai: 'AI', memory: 'Memory', hub: 'Hub', forms: 'Forms', pictures: 'Pictures', email: 'Email', backups: 'Backups', puzzle: 'Puzzle Agent' };
/** What this app uses, so the Test can say which of them still has to be switched on in the Network Manager. */
const USED = ['signin', 'hub', 'memory', 'ai', 'pictures'];

/** GET /v1: which app the key belongs to and what is switched on for it. Never throws. */
export async function testApi() {
  try {
    const d = await tavviApi('');
    if (typeof d?.app !== 'string' || !d.features || typeof d.features !== 'object') return { ok: false, error: "That address answered, but not like api.tavvi.app" };
    const name = (k) => FEATURE_NAMES[k] || k;
    return {
      ok: true, app: d.app, name: String(d.name || d.app), ai: !!d.features.ai,
      features: Object.keys(d.features).filter((k) => d.features[k]).map(name), off: USED.filter((k) => !d.features[k]).map(name),
      clientIdMatches: d.app === clientId(),
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
