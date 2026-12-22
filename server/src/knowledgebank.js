// The Knowledge Bank through api.tavvi.app (optional): the owner's one place for AI keys and for what their apps learn.
// It uses the Tavvi.app app key (tavviapi.js), set on Site settings. Without it nothing here does anything and the app
// works as before. Read on every call, so a change needs no restart.
//  - AI: ai.js sends Claude requests through /v1/ai/anthropic; the app has no AI key itself.
//  - Learning: lasting facts go to /v1/memory/remember, and an admin approving or turning down what Claude asked for
//    or suggested goes to /v1/memory/feedback. Fire-and-forget: 4 s timeout, never throws, never holds a request up.
import { onSettingsChange } from './settings.js';
import { appKey, apiUrl, testApi } from './tavviapi.js';

const TIMEOUT = 4000;
const SOURCE = 'Mileage Tracker';

/** { url, key, ai } when the app key is set, else null. `ai` is where Claude's requests go. */
export function config() {
  return appKey() ? { url: apiUrl(), key: appKey(), ai: `${apiUrl()}/v1/ai/anthropic` } : null;
}
export const configured = () => !!config();

// What the bank said last time it was asked (Test, or the first AI check): kept a few minutes.
let hub = { at: 0, result: null };

/** Ask api.tavvi.app whether the app key works and whether AI is switched on for this app. The key never comes back. */
export async function test() {
  const c = config();
  if (!c) return { ok: false, error: 'Add the Tavvi.app app key first' };
  const r = await testApi();
  return remember4(c, r.ok ? { ok: true, app: { name: r.name }, ai: r.ai, providers: r.ai ? ['Claude'] : [], anthropic: r.ai } : r);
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
      const r = await fetch(`${c.url}/v1/memory${path}`, {
        method: 'POST', signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${c.key}` },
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
  return post('/remember', {
    kind: KINDS.includes(kind) ? kind : 'lesson', content: String(content || '').slice(0, 2000),
    ...(topic ? { topic: String(topic).slice(0, 100) } : {}), source: SOURCE,
  });
}
/** The owner approved or turned down something (a request or suggestion from Claude). */
export function feedback(content, approved, { topic, note } = {}) {
  return post('/feedback', {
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
