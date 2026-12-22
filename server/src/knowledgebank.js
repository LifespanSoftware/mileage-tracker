// The Knowledge Bank hub (optional): the owner's one place for AI keys and for what their apps learn.
// Set on Site settings (the bank's address and this app's hub key, from the bank's admin page: Apps → Issue
// hub key), or with KNOWLEDGE_BANK_URL and KNOWLEDGE_BANK_KEY in the environment. With either missing,
// nothing here does anything and the app works as before. Read on every call, so a change needs no restart.
// With the Tavvi.app app key set (tavviapi.js) everything goes to api.tavvi.app/v1 with that one key instead, and the
// two settings above are only the fallback for a server that hasn't moved over.
//  - AI: ai.js sends Claude requests through `${url}/anthropic` with the hub key; the app has no AI key itself.
//  - Learning: lasting facts go to /api/remember, and an admin approving or turning down what Claude asked for
//    or suggested goes to /api/feedback. Fire-and-forget: 4 s timeout, never throws, never holds a request up.
import { setting, onSettingsChange } from './settings.js';
import { appKey, apiUrl, testApi } from './tavviapi.js';

const TIMEOUT = 4000;
const SOURCE = 'Mileage Tracker';

/**
 * The bank's own address. People often paste the admin page (https://bank/admin), an endpoint (…/mcp,
 * …/api/hub, …/health) or a link with ?… or #…: those are trimmed back to the bank. A bank under a path is kept.
 */
export function cleanUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  let x;
  try { x = new URL(s); } catch { return s.replace(/\/+$/, ''); }
  const p = x.pathname.replace(/\/+$/, '').replace(/\/(admin|mcp|health|api(\/hub)?)$/i, '');
  return (x.origin + p).replace(/\/+$/, '');
}

/** { url, key, ai } when the app key (or the older address and hub key) is set, else null. `ai` is where Claude's requests go. */
export function config() {
  if (appKey()) return { url: apiUrl(), key: appKey(), ai: `${apiUrl()}/v1/ai/anthropic`, v1: true };
  const url = cleanUrl(setting('KNOWLEDGE_BANK_URL'));
  const key = String(setting('KNOWLEDGE_BANK_KEY') || '').trim();
  return url && key ? { url, key, ai: `${url}/anthropic` } : null;
}
export const configured = () => !!config();

// What the bank said last time it was asked (Test, or the first AI check): kept a few minutes.
let hub = { at: 0, result: null };

/** Ask the bank's /api/hub whether the key works and which AI providers this app may use. The key never comes back. */
export async function test() {
  const c = config();
  if (!c) return { ok: false, error: 'Add the Knowledge Bank address and hub key first' };
  if (c.v1) {
    const r = await testApi();
    return remember4(c, r.ok ? { ok: true, app: { name: r.name }, ai: r.ai, providers: r.ai ? ['Claude'] : [], anthropic: r.ai } : r);
  }
  let r;
  try {
    r = await fetch(`${c.url}/api/hub`, { headers: { 'x-api-key': c.key, accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  } catch (e) {
    return remember4(c, { ok: false, error: `Couldn't reach the Knowledge Bank: ${e.name === 'TimeoutError' ? 'no answer in 10 s' : e.cause?.code || e.cause?.message || e.message}` });
  }
  if (r.status === 401 || r.status === 403) return remember4(c, { ok: false, error: "The Knowledge Bank didn't accept the hub key" });
  if (r.status === 404) return remember4(c, { ok: false, error: `Nothing at ${c.url}/api/hub. Use the bank's own address, like https://bank.example.com, not a page on it.` });
  if (!r.ok) return remember4(c, { ok: false, error: `The Knowledge Bank answered HTTP ${r.status}` });
  const j = await r.json().catch(() => null);
  if (!j || typeof j !== 'object' || !Array.isArray(j.providers)) return remember4(c, { ok: false, error: "That address answered, but it doesn't look like a Knowledge Bank" });
  // The app's policy lists the providers it may use (none listed means all of them).
  const allowed = Array.isArray(j.policy?.providers) ? j.policy.providers : [];
  const ready = j.providers.filter((p) => p && p.ready && (!allowed.length || allowed.includes(p.id)));
  const aiOn = j.policy ? j.policy.enabled !== false : true;
  return remember4(c, { ok: true, app: j.app || null, ai: aiOn, providers: ready.map((p) => String(p.name || p.id)), anthropic: aiOn && ready.some((p) => p.id === 'anthropic') });
}
function remember4(c, result) {
  hub = { at: Date.now(), result, for: `${c.url} ${c.key}` };
  return result;
}

/** Whether Claude can be reached through the hub. Asks the bank at most every ten minutes. */
export async function aiAvailable({ wait = true } = {}) {
  const c = config();
  if (!c) return false;
  const fresh = hub.result && hub.for === `${c.url} ${c.key}` && Date.now() - hub.at < 10 * 60 * 1000;
  if (!fresh) {
    if (!checking) checking = test().finally(() => { checking = null; });
    if (wait) await checking;
    else if (hub.for !== `${c.url} ${c.key}`) return false;
  }
  return !!hub.result?.anthropic;
}
let checking = null;
/** The last answer, without asking again (for the status page). */
export const lastTest = () => (configured() ? hub.result : null);

const pending = new Set();
/** POST to the bank in the background. The promise always resolves: true when the bank took it (any 2xx). */
export function post(path, body) {
  const c = config();
  if (!c) return Promise.resolve(false);
  const p = (async () => {
    try {
      const r = await fetch(c.v1 ? `${c.url}/v1/memory${path.replace(/^\/api/, '')}` : c.url + path, {
        method: 'POST', signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'content-type': 'application/json', ...(c.v1 ? { authorization: `Bearer ${c.key}` } : { 'x-api-key': c.key }) },
        body: JSON.stringify(body),
      });
      if (!r.ok) console.warn(`Knowledge Bank ${path}: HTTP ${r.status}`);
      return r.ok;
    } catch (e) {
      console.warn(`Knowledge Bank ${path}: ${e.name === 'TimeoutError' ? 'no answer in 4 s' : e.message}`);
      return false;
    }
  })();
  pending.add(p);
  p.finally(() => pending.delete(p));
  return p;
}
/** Wait for the calls in flight (tests). */
export const settle = () => Promise.all([...pending]);

const KINDS = ['preference', 'fact', 'lesson', 'pattern', 'goal'];
/** A lasting fact, preference or lesson about the owner or how they use the app. One idea, in a plain sentence. */
export function remember(content, { kind = 'lesson', topic } = {}) {
  return post('/api/remember', {
    kind: KINDS.includes(kind) ? kind : 'lesson', content: String(content || '').slice(0, 2000),
    ...(topic ? { topic: String(topic).slice(0, 100) } : {}), source: SOURCE,
  });
}
/** The owner approved or turned down something (a request or suggestion from Claude). */
export function feedback(content, approved, { topic, note } = {}) {
  return post('/api/feedback', {
    content: String(content || '').slice(0, 2000), approved: !!approved,
    ...(topic ? { topic } : {}), ...(note ? { note: String(note).slice(0, 500) } : {}), source: SOURCE,
  });
}

// Ask the bank again when its address or key changes, so the app knows straight away whether AI is there.
let lastConfig = '';
onSettingsChange(() => {
  const c = config();
  const now = c ? `${c.url} ${c.key}` : '';
  if (now !== lastConfig) { lastConfig = now; if (c) aiAvailable({ wait: false }); }
});
