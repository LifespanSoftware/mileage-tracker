// Claude's automatic checks for the release checklist (the connector's probe, save_check with steps, and run_checks).
// A check is a short list of read-only steps against the live app:
//   { path, method?, status?, contains?, absent?, headers? }   a GET or HEAD to the app itself, not signed in
//   { tool, args?, contains?, absent? }                        one of the connector's read-only tools
// covers 'all' says the steps test everything the line says; 'part' comes with byHand, what a person still has to try.
import { query } from './db.js';
import { HttpError } from './http.js';
import { checklistLines } from './changelog.js';
import { markLine } from './admin.js';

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

/** Keeps the steps for one line, runs them, and records the result as Claude's mark. */
export async function saveCheck({ version, line, covers, byHand, steps }, by, runTool) {
  const v = checklistLines().find((x) => x.version === String(version));
  const found = Number.isInteger(line) ? v?.lines[line - 1] : null;
  if (!found) throw new HttpError(404, `There is no line ${line} in the "Try it" list for ${version}`);
  if (covers === 'part' && !byHand) throw bad('by_hand: with covers "part", say what a person still has to try');
  await query(
    `INSERT INTO checklist_checks (version, line_key, covers, by_hand, steps, saved_by) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (version, line_key) DO UPDATE SET covers=EXCLUDED.covers, by_hand=EXCLUDED.by_hand, steps=EXCLUDED.steps, saved_by=EXCLUDED.saved_by, saved_at=now()`,
    [v.version, found.key, covers, byHand, JSON.stringify(steps), by]);
  return runSaved({ version: v.version, line_key: found.key, covers, by_hand: byHand, steps }, line, by, runTool);
}

async function runSaved(c, line, by, runTool) {
  const r = await probe(c.steps, runTool);
  const scope = c.covers === 'all' ? 'covers the whole line' : `covers part of it; by hand: ${c.by_hand}`;
  const note = `Automatic check, ${scope}. ${r.results.map((x) => `${x.ok ? 'OK' : 'FAILED'} ${x.step}: ${x.saw}`).join('. ')}`;
  await markLine({ version: c.version, line: c.line_key, result: r.ok ? 'pass' : 'fail', note, checker: 'claude', by });
  return { version: c.version, line, covers: c.covers, byHand: c.by_hand || null, ...r };
}

/** Runs every saved check again (or one version's). A line reworded since has no check to run. */
export async function runChecks(version, by, runTool) {
  const { rows } = await query('SELECT * FROM checklist_checks WHERE ($1::text IS NULL OR version=$1) ORDER BY version, saved_at', [version || null]);
  const versions = checklistLines();
  const checks = [];
  for (const c of rows) {
    const at = versions.find((v) => v.version === c.version)?.lines.findIndex((l) => l.key === c.line_key) ?? -1;
    if (at >= 0) checks.push(await runSaved(c, at + 1, by, runTool));
  }
  return { ran: checks.length, failed: checks.filter((c) => !c.ok).length, skippedReworded: rows.length - checks.length, checks };
}
