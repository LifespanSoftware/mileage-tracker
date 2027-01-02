// The connector's probe: Claude tries something on the live app once. The app's own checks are in feature-checks.js.
// A probe is a short list of read-only steps against the live app:
//   { path, method?, status?, contains?, absent?, headers? }   a GET or HEAD to the app itself, not signed in
//   { tool, args?, contains?, absent? }                        one of the connector's read-only tools
import { HttpError } from './http.js';

const MAX_STEPS = 20;
const bad = (m) => new HttpError(400, m);
const texts = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map(String).slice(0, 20);

/** Checks the shape of the steps; throws saying what is wrong. */
export function parseSteps(raw) {
  if (!Array.isArray(raw) || !raw.length) throw bad('steps: give at least one step');
  if (raw.length > MAX_STEPS) throw bad(`steps: at most ${MAX_STEPS}`);
  return raw.map((s, i) => {
    const common = { contains: texts(s?.contains), absent: texts(s?.absent) };
    if (typeof s?.tool === 'string') return { tool: s.tool, args: s.args && typeof s.args === 'object' ? s.args : {}, ...common };
    const path = String(s?.path ?? '');
    // Only this app: "//host" and "/\host" would be another one.
    if (!/^\/(?![/\\])\S*$/.test(path)) throw bad(`steps[${i}]: path must start with / and be a page or address of this app`);
    const headers = Object.fromEntries(Object.entries(s.headers && typeof s.headers === 'object' ? s.headers : {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const status = s.status === undefined ? null : Number(s.status);
    if (status !== null && !(status >= 100 && status < 600)) throw bad(`steps[${i}]: status must be an HTTP status`);
    return { path, method: s.method === 'HEAD' ? 'HEAD' : 'GET', status, headers, ...common };
  });
}

const compare = (body, { contains, absent }) => [
  ...contains.filter((t) => !body.includes(t)).map((t) => `missing "${t}"`),
  ...absent.filter((t) => body.includes(t)).map((t) => `has "${t}"`),
];

async function runStep(step, runTool) {
  const name = step.tool ? `${step.tool}(${Object.keys(step.args).length ? JSON.stringify(step.args) : ''})` : `${step.method} ${step.path}`;
  try {
    if (step.tool) {
      const wrong = compare(JSON.stringify(await runTool(step.tool, step.args)), step);
      return { step: name, ok: !wrong.length, saw: wrong.join('; ') || 'answered as expected' };
    }
    const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}${step.path}`, {
      method: step.method, redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'Mileage Tracker checks' },
    });
    const body = await res.text();
    const wrong = [];
    if (step.status === null ? res.status >= 400 : res.status !== step.status) wrong.push(`status ${res.status}${step.status === null ? '' : `, not ${step.status}`}`);
    for (const [h, want] of Object.entries(step.headers)) {
      const got = res.headers.get(h);
      if (got === null) wrong.push(`no ${h} header`);
      else if (!got.toLowerCase().includes(want.toLowerCase())) wrong.push(`${h} is "${got.slice(0, 120)}"`);
    }
    wrong.push(...compare(body, step));
    return { step: name, ok: !wrong.length, saw: wrong.join('; ') || `status ${res.status}` };
  } catch (e) {
    return { step: name, ok: false, saw: e.message };
  }
}

/** Runs the steps once. Saves nothing. */
export async function probe(steps, runTool) {
  const results = [];
  for (const s of steps) results.push(await runStep(s, runTool));
  return { ok: results.every((r) => r.ok), results };
}
