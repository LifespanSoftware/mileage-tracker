// The Network Manager's calls to this app (HUB_INTEGRATION.md sections 1 and 2): everything under /api/hub. Each call is
// signed with the app key (X-Tavvi-Signature, TAVVI_API.md section 3) and at most 5 minutes old; an action also names who
// asked (X-Hub-Actor), which goes in the activity log as "Network Manager: name". Lists answer { items, next }.
import { verifyTavviSignature } from '@lifespan/account-client';
import { query } from './db.js';
import { HttpError, readRaw, sendJson } from './http.js';
import { appKey, clientId } from './tavviapi.js';
import { changesSince, outboxState, queueEvent } from './outbox.js';
import { audit } from './audit.js';
import { netdb } from './networkdb.js';
import { statsFor } from './usage.js';
import { VERSION, statusReport, checklist, markLine, featureList, setFeature } from './admin.js';
import { listJobs, findJob, runJob } from './jobs.js';
import { decideChange, changeOut } from './changes.js';
import { updateStatus, requestUpdate } from './updates.js';
import { getKeep, backupSchedule, runBackup, exclusive, NETWORK_RESTORE } from './backup.js';
import { maintenanceOn, maintenanceMessage, saveSettings } from './settings.js';
import {
  STATUSES, activeAnnouncements, addAnnouncement, hubMessage, removeAnnouncement, replyToMessage, saveLegal, setMessageStatus,
  exportFor,
} from './support.js';
import { TODO_STATUSES, PRIORITIES, addTodo, changeTodo, listTodo } from './ideas.js';
import { approveUser, rejectUser, waitingUser } from './signup.js';
import { plans } from './plans.js';
import { findUser, isLastAdmin, setBlocked, deleteUser } from './people.js';

export const GROUPS = ['status', 'changes', 'messages', 'todo', 'approvals', 'people', 'errors', 'audit', 'jobs', 'backups', 'updates', 'checklist', 'stats', 'legal', 'switches', 'plans', 'data'];
export const ROLES = ['admin', 'user'];
const HUB_VERSION = '1';
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const bad = (message) => new HttpError(400, message);
const missing = (what) => new HttpError(404, `There is no ${what} with that id`);
const page = (rows, take, out, id = (r) => String(r.id)) => ({ items: rows.slice(0, take).map(out), next: rows.length > take ? id(rows[take - 1]) : null });
const takeOf = (q) => Math.min(200, Math.max(1, Math.floor(Number(q.get('limit'))) || 50));
const cursorOf = (q) => (/^\d{1,15}$/.test(q.get('cursor') || '') ? q.get('cursor') : null);

/** Who asked, from X-Hub-Actor, in the shape of an admin for the code that takes one. */
export function readActor(header) {
  try {
    const a = JSON.parse(header);
    const sub = clip(a?.sub, 200);
    if (!sub) return null;
    return { id: null, username: a.claude === true ? 'Claude (Network Manager)' : `Network Manager: ${clip(a.name, 100) || sub}` };
  } catch { return null; }
}

// ───────────────────────── The groups ─────────────────────────

async function status() {
  const r = await statusReport();
  return {
    app: clientId(), version: r.version, needs_attention: r.needsAttention.map(({ level, title, detail }) => ({ level, title, detail })),
    uptime_seconds: r.uptimeSeconds, database: { ok: true, bytes: r.database.sizeBytes, on: r.database.inUse.use },
    disk: r.disk && { free_bytes: r.disk.freeBytes, total_bytes: r.disk.totalBytes },
    counts: { users: r.counts.users, journeys: r.counts.journeys, fuel_purchases: r.counts.fuelPurchases }, outbox: await outboxState(),
  };
}

async function messages({ q }) {
  const st = STATUSES.includes(q.get('status')) ? q.get('status') : null;
  const take = takeOf(q);
  const before = UUID_RE.test(q.get('cursor') || '') ? q.get('cursor') : null;
  const { rows } = await query(
    `SELECT * FROM support_messages m WHERE kind <> 'idea' AND ($1::text IS NULL OR status=$1)
       AND ($2::uuid IS NULL OR (created_at, id) < (SELECT created_at, id FROM support_messages WHERE id=$2)) ORDER BY created_at DESC, id DESC LIMIT $3`, [st, before, take + 1]);
  return page(rows, take, hubMessage);
}
async function messageRow(id) {
  if (!UUID_RE.test(id)) throw missing('message');
  const { rows } = await query("SELECT * FROM support_messages WHERE id=$1 AND kind <> 'idea'", [id]);
  if (!rows[0]) throw missing('message');
  return rows[0];
}
const withThread = (m) => ({
  ...hubMessage(m), text: m.text,
  // A reply from before replies were kept one by one is only in `reply`.
  thread: [{ from: 'person', text: m.text, at: m.created_at }, ...(m.thread.length || !m.reply ? m.thread : [{ from: 'team', text: m.reply, at: null }])],
});

function todoInput(b) {
  if (b.priority !== undefined && !PRIORITIES.includes(b.priority)) throw bad(`priority must be ${PRIORITIES.join(', ')}`);
  if (b.status !== undefined && !TODO_STATUSES.includes(b.status)) throw bad(`status must be ${TODO_STATUSES.join(', ')}`);
  return { title: clip(b.title, 200) || undefined, notes: b.notes === undefined ? undefined : clip(b.notes, 4000), priority: b.priority, status: b.status };
}
async function editTodo({ id, body, actor, ip }, values, change) {
  const item = await changeTodo(id, values || todoInput(body), change);
  if (!item) throw missing('to-do');
  await audit(actor, 'hub.todo', { target: item.title, detail: { change: change || 'edited' }, ip });
  return { ok: true, item };
}

const approvalOut = (r) => {
  const c = changeOut(r);
  return {
    id: String(c.id), kind: 'claude_change', change: c.kind, summary: c.summary, reason: c.reason, status: c.status, result: c.result,
    requested_by: c.requestedBy, requested_at: c.requestedAt, decided_by: c.decidedBy, decided_at: c.decidedAt,
  };
};
async function approvals({ q }) {
  const st = q.get('status') || 'pending';
  const { rows } = await query("SELECT * FROM change_requests WHERE $1 = 'all' OR status=$1 ORDER BY id DESC LIMIT 200", [st]);
  const people = ['pending', 'all'].includes(st) ? (await query('SELECT * FROM users WHERE pending_approval AND email_confirmed ORDER BY created_at DESC')).rows : [];
  return { items: [...people.map(waitingUser), ...rows.map(approvalOut)], next: null };
}
async function decide({ id, actor, ip }, approve) {
  if (id.startsWith('user-')) {
    await (approve ? approveUser : rejectUser)(id.slice(5), actor, ip);
    return { ok: true, approval: { id, kind: 'new_user', status: approve ? 'applied' : 'rejected' } };
  }
  return { ok: true, approval: approvalOut(await decideChange(id, approve, actor, ip)) };
}

// Who uses the app. Only counts go with them, never journeys, and their role is changed in Network Manager → Accounts.
const PERSON_STATUS = `CASE WHEN NOT u.is_active THEN 'blocked' WHEN u.pending_approval THEN 'waiting' WHEN u.invited_at IS NOT NULL THEN 'invited' ELSE 'active' END`;
const PERSON_SQL = `SELECT u.*, ${PERSON_STATUS} AS status,
    (SELECT max(last_seen_at) FROM sessions s WHERE s.user_id=u.id) AS last_seen_at,
    (SELECT count(*)::int FROM trips t WHERE t.user_id=u.id AND NOT t.deleted) AS trip_count,
    (SELECT max(trip_date)::text FROM trips t WHERE t.user_id=u.id AND NOT t.deleted) AS last_trip
  FROM users u`;
const personOut = (u) => ({
  id: u.id, name: u.display_name || u.username, email: u.email || (u.username.includes('@') ? u.username : ''), username: u.username,
  role: u.is_admin ? 'admin' : 'user', status: u.status, tavvi_sub: u.tavvi_sub || null, two_step: !!u.totp_enabled,
  created_at: u.created_at, last_seen_at: u.last_seen_at,
  facts: [{ label: 'Journeys', value: u.trip_count }, ...(u.last_trip ? [{ label: 'Last journey', value: u.last_trip }] : [])],
  approval_id: u.status === 'waiting' && u.email_confirmed ? waitingUser(u).id : null,
});
async function people({ q }) {
  const take = takeOf(q);
  const after = UUID_RE.test(q.get('cursor') || '') ? q.get('cursor') : null;
  const { rows } = await query(
    `${PERSON_SQL} WHERE ($1 = '' OR strpos(lower(u.username || ' ' || u.display_name || ' ' || COALESCE(u.email, '')), lower($1)) > 0)
       AND ($2 = '' OR ${PERSON_STATUS} = $2) AND ($3::uuid IS NULL OR u.username > (SELECT username FROM users WHERE id=$3))
     ORDER BY u.username LIMIT $4`, [clip(q.get('q'), 100), clip(q.get('status'), 20), after, take + 1]);
  return page(rows, take, personOut);
}
async function onePerson({ id }) {
  const { rows } = await query(`${PERSON_SQL} WHERE u.id=$1`, [(await findUser(id)).id]);
  return personOut(rows[0]);
}
async function block({ id, actor, ip }, on) {
  await setBlocked(id, on, actor, ip);
  return { ok: true, person: await onePerson({ id }) };
}
async function exportPerson({ id, actor, ip }) {
  const u = await findUser(id);
  await audit(actor, 'account.export', { target: u.username, ip });
  return { filename: `mileage-tracker-${u.username}.json`, data: await exportFor(u) };
}
async function deletePerson({ id, body, actor, ip }) {
  const u = await findUser(id);
  const typed = clip(body.confirm, 200).toLowerCase();
  if (!typed || ![u.username, u.email].some((v) => v && v.toLowerCase() === typed)) throw bad("That isn't their email address or username");
  if (await isLastAdmin(u)) throw new HttpError(409, 'There must always be at least one active admin');
  await deleteUser(u);
  await audit(actor, 'user.delete', { target: u.username, ip });
  return { ok: true };
}

const errorOut = (e) => ({
  id: String(e.id), source: e.source, message: e.message, path: e.context?.path || null, count: e.count,
  first_seen: e.first_at, last_seen: e.last_at, status: e.resolved_at ? 'resolved' : 'open', resolved_at: e.resolved_at,
});
async function errors({ q }) {
  const take = takeOf(q);
  const st = ['open', 'resolved'].includes(q.get('status')) ? q.get('status') : null;
  const { rows } = await query(
    `SELECT * FROM error_log WHERE ($1::text IS NULL OR ($1 = 'open') = (resolved_at IS NULL))
       AND ($2::bigint IS NULL OR (last_at, id) < (SELECT last_at, id FROM error_log WHERE id=$2)) ORDER BY last_at DESC, id DESC LIMIT $3`, [st, cursorOf(q), take + 1]);
  return page(rows, take, errorOut);
}
async function errorRow(id) {
  const { rows } = await query('SELECT * FROM error_log WHERE id=$1', [/^\d{1,15}$/.test(id) ? id : 0]);
  if (!rows[0]) throw missing('error');
  return rows[0];
}
async function oneError({ id }) {
  const e = await errorRow(id);
  const { rows } = await query('SELECT id, name, email, created_at FROM support_messages WHERE error_id=$1 ORDER BY created_at', [e.id]);
  return { ...errorOut(e), stack: e.stack, context: e.context, reported_by: rows.map((r) => ({ message: r.id, name: r.name, email: r.email, at: r.created_at })) };
}
async function setResolved({ id, actor, ip }, resolve) {
  await errorRow(id);
  const { rows: [e] } = await query(`UPDATE error_log SET resolved_at = ${resolve ? 'now()' : 'NULL'} WHERE id=$1 RETURNING *`, [id]);
  await queueEvent(resolve ? 'error.resolved' : 'error.reopened', { id: String(e.id), message: e.message, by: actor.username });
  await audit(actor, resolve ? 'error.resolve' : 'error.reopen', { target: e.message.slice(0, 200), ip });
  return { ok: true, error: errorOut(e) };
}

async function auditList({ q }) {
  const take = takeOf(q);
  const since = Number.isNaN(Date.parse(q.get('since') || '')) ? null : new Date(q.get('since'));
  const { rows } = await query(
    `SELECT * FROM audit_log WHERE ($1::timestamptz IS NULL OR at >= $1) AND ($2::bigint IS NULL OR id < $2)
       AND ($3 = '' OR strpos(lower(actor || ' ' || action || ' ' || target), lower($3)) > 0) ORDER BY id DESC LIMIT $4`, [since, cursorOf(q), clip(q.get('q'), 100), take + 1]);
  return page(rows, take, (r) => ({ id: String(r.id), at: r.at, actor: r.actor, action: r.action, target: r.target, detail: r.detail, ip: r.ip }));
}

const jobOut = (j) => ({
  id: j.id, name: j.name, description: j.describe, schedule: j.schedule, running: j.running, next_run_at: j.nextRunAt,
  last_run: j.lastRun && { at: j.lastRun.finishedAt || j.lastRun.startedAt, ok: j.lastRun.status === 'ok', message: j.lastRun.result },
});

async function backups() {
  const { rows } = await query(`SELECT filename, min(created_at) AS at, max(size_bytes) AS bytes, bool_and(status='ok') AS ok,
    string_agg(target || CASE WHEN status='ok' THEN '' ELSE ': ' || COALESCE(error, 'failed') END, '; ') AS places FROM backups GROUP BY filename ORDER BY at DESC LIMIT 20`);
  const items = rows.map((r) => ({ file: r.filename, ok: r.ok, at: r.at, finished_at: r.at, bytes: r.bytes === null ? null : Number(r.bytes), size: r.bytes === null ? null : Number(r.bytes), message: r.places }));
  return {
    schedule: backupSchedule(), keep: await getKeep(), last: items[0] || null, items, next: null,
    restore: netdb.onNetwork() ? NETWORK_RESTORE : "A restore is done on the app's own Settings, Backups, behind its confirmation.",
  };
}
/** Copy the data to the network database. The app stays on its own. */
async function copyData({ actor }) {
  const r = await exclusive(async () => {
    try { return await netdb.copy(actor.username); } catch (e) { throw new HttpError(409, e.message); }
  });
  if (!r.ok) throw new HttpError(502, r.error);
  return r;
}
async function backupNow({ actor, ip }) {
  return exclusive(async () => {
    const results = await runBackup({ createdBy: actor.username });
    await audit(actor, 'backup.create', { target: results[0]?.filename || '', detail: { results: results.map((r) => `${r.target}: ${r.status}`) }, ip });
    return { ok: results.every((r) => r.status === 'ok'), backup: { file: results[0]?.filename, results: results.map((r) => ({ place: r.target, ok: r.status === 'ok', message: r.error || '' })) } };
  });
}

async function updates() {
  const u = await updateStatus();
  return {
    running: u.current?.version || VERSION, newest: u.latest?.version || null, available: !!u.available, checked_at: u.latest?.checkedAt || null,
    check_error: u.latest?.error || null, state: u.state || 'idle', what_changed: u.whatsNew || '', progress: u.progress || null, last_update: u.lastUpdate || null,
    held: !!u.held, can_update_itself: u.present, how_to: u.howTo || null,
    kept_versions: (u.versions || []).map((v) => ({ version: v.version, installed_at: v.installedAt || null, current: !!v.current, can_go_back: !v.current && v.readsDatabase })),
  };
}
async function updateAction({ body, actor, ip }, action) {
  let tag;
  if (action === 'goback') {
    const version = clip(body.version, 40).replace(/^v/, '');
    tag = ((await updateStatus()).versions || []).find((v) => v.version === version)?.tag;
    if (!tag) throw bad("That version isn't kept on the server");
  }
  const out = await requestUpdate(action, actor.username, tag);
  await audit(actor, `update.${action}`, { target: clip(body.version, 40), ip });
  return { ok: true, ...out };
}

async function checklistOut({ q }) {
  const day = q.get('day');
  const all = await checklist();
  const pick = day ? all.filter((v) => v.date === day) : all.filter((v) => v.version === VERSION);
  return {
    day: day || null, next: null,
    items: pick.flatMap((v) => v.lines.map((l, i) => ({ id: l.key, line: l.key, number: i + 1, version: v.version, date: v.date, day: v.date, text: l.text, mark: l.person, automatic: l.claude }))),
  };
}
async function mark({ id, body, actor, ip }) {
  const v = (await checklist()).find((x) => x.lines.some((l) => l.key === id));
  if (!v) throw missing('checklist line');
  const out = await markLine({ version: v.version, line: id, result: body.result ?? null, note: body.note, checker: 'person', by: actor.username });
  await audit(actor, 'checklist.mark', { target: `${out.version}: ${out.text.slice(0, 150)}`, detail: { result: out.result }, ip });
  return { ok: true, line: out };
}

const maintenance = () => ({ on: maintenanceOn(), message: maintenanceMessage() });
async function setMaintenance({ body, actor, ip }) {
  if (typeof body.on !== 'boolean') throw bad('on must be true or false');
  await saveSettings({ MAINTENANCE_MODE: String(body.on), ...(typeof body.message === 'string' ? { MAINTENANCE_MESSAGE: clip(body.message, 300) || null } : {}) }, actor.username);
  await audit(actor, body.on ? 'maintenance.on' : 'maintenance.off', { ip });
  return { ok: true, ...maintenance() };
}
const flagOut = (f) => ({ name: f.name, title: f.title, description: f.describe, on: f.on });

function yesterday() { return new Date(Date.now() - 86400000).toISOString().slice(0, 10); }
async function stats({ q }) {
  const day = q.get('day') || yesterday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(`${day}T00:00:00Z`).toJSON()?.slice(0, 10) !== day) throw bad('day is like 2026-12-14');
  return statsFor(day);
}

/** Paid plans: the plans themselves, and one person's (plans.js). */
async function plansCall(method, path, { body, actor, ip }) {
  const r = await plans.hub(method, path, body);
  if (r.status !== 200) throw new HttpError(r.status, r.body.error);
  if (method === 'PUT' && path === '/plans') await audit(actor, 'hub.plans', { target: body.state, ip });
  return r.body;
}

// ───────────────────────── The addresses ─────────────────────────
// "METHOD path" with :id for the one changing part. A path in ACTIONS changes something, so it needs X-Hub-Actor.

const READS = {
  'GET ': async () => ({ app: clientId(), version: VERSION, groups: GROUPS, roles: ROLES }),
  'GET status': status,
  'GET changes': ({ q }) => changesSince(q.get('since') ?? q.get('cursor'), q.get('limit')),
  'GET messages': messages,
  'GET messages/:id': async ({ id }) => withThread(await messageRow(id)),
  'GET todo': async ({ q }) => ({ items: await listTodo(q.get('status')), next: null }),
  'GET approvals': approvals,
  'GET people': people,
  'GET people/:id': onePerson,
  'GET errors': errors,
  'GET errors/:id': oneError,
  'GET audit': auditList,
  'GET jobs': async () => ({ items: (await listJobs()).map(jobOut), next: null }),
  'GET backups': backups,
  'GET updates': updates,
  'GET checklist': checklistOut,
  'GET stats': stats,
  'GET maintenance': maintenance,
  'GET flags': async () => ({ items: featureList().map(flagOut), next: null }),
  'GET plans': (c) => plansCall('GET', '/plans', c),
  'GET data': () => netdb.status(),
  'GET announcements': async () => ({ items: await activeAnnouncements(), next: null }),
};
const ACTIONS = {
  'POST messages/:id/reply': async ({ id, body, actor, ip }) => {
    await messageRow(id);
    if (!clip(body.text, 4000)) throw bad('The reply is empty');
    return { ok: true, message: withThread(await replyToMessage(id, clip(body.text, 4000), actor, ip)) };
  },
  'POST messages/:id/status': async ({ id, body, actor, ip }) => {
    await messageRow(id);
    if (!STATUSES.includes(body.status)) throw bad(`status must be ${STATUSES.join(', ')}`);
    return { ok: true, message: hubMessage(await setMessageStatus(id, body.status, actor, ip)) };
  },
  'POST todo': async ({ body, actor, ip }) => {
    const v = todoInput(body);
    if (!v.title) throw bad('A to-do needs a title');
    const item = await addTodo({ title: v.title, notes: v.notes || '', priority: v.priority || 'normal', by: actor.username });
    await audit(actor, 'hub.todo', { target: item.title, detail: { change: 'added' }, ip });
    return { ok: true, item };
  },
  'PATCH todo/:id': (c) => editTodo(c),
  'POST todo/:id/roadmap': (c) => editTodo(c, { status: 'added' }, 'added_to_roadmap'),
  'POST approvals/:id/approve': (c) => decide(c, true),
  'POST approvals/:id/refuse': (c) => decide(c, false),
  'POST people/:id/block': (c) => block(c, true),
  'POST people/:id/unblock': (c) => block(c, false),
  'POST people/:id/export': exportPerson,
  'POST people/:id/delete': deletePerson,
  'POST errors/:id/resolve': (c) => setResolved(c, true),
  'POST errors/:id/reopen': (c) => setResolved(c, false),
  'POST jobs/:id/run': async ({ id, actor, ip }) => {
    const job = findJob(id);
    const run = await runJob(job, actor.username);
    await audit(actor, 'job.run', { target: job.name, detail: { status: run.status, result: run.result }, ip });
    return { ok: run.status === 'ok', result: { at: run.finishedAt, ok: run.status === 'ok', message: run.result } };
  },
  'POST backups/run': backupNow,
  'POST data/copy': copyData,
  'POST updates/check': (c) => updateAction(c, 'check'),
  'POST updates/install': (c) => updateAction(c, 'install'),
  'POST updates/go-back': (c) => updateAction(c, 'goback'),
  'POST updates/resume': (c) => updateAction(c, 'resume'),
  'POST checklist/:id/mark': mark,
  'PUT legal': async ({ body, actor, ip }) => {
    const saved = await saveLegal(body.documents);
    await audit(actor, 'hub.legal', { target: body.documents.map((d) => `${d.kind} ${d.version}`).join(', '), ip });
    return { ok: true, saved };
  },
  'PUT maintenance': setMaintenance,
  'PUT flags/:id': async ({ id, body, actor, ip }) => ({ ok: true, ...flagOut(await setFeature(id, body.on, actor, ip)) }),
  'PUT plans': (c) => plansCall('PUT', '/plans', c),
  'PUT plans/people/:id': (c) => plansCall('PUT', `/plans/people/${encodeURIComponent(c.id)}`, c),
  'POST announcements': async ({ body, actor, ip }) => ({ ok: true, id: await addAnnouncement(body, actor, ip) }),
  'DELETE announcements/:id': async ({ id, actor, ip }) => removeAnnouncement(id, actor, ip),
};

/** The handler for a call, trying the exact address before one with an id: { run, action, id }, or null. */
function route(method, path) {
  const parts = path.split('/').filter(Boolean);
  const tries = [[parts.join('/'), undefined]];
  if (parts.length > 1) tries.push([[parts[0], ':id', ...parts.slice(2)].join('/'), decodeURIComponent(parts[1])]);
  if (parts.length === 3) tries.push([`${parts[0]}/${parts[1]}/:id`, decodeURIComponent(parts[2])]);
  for (const [p, id] of tries) {
    const key = `${method} ${p}`;
    if (READS[key]) return { run: READS[key], action: false, id };
    if (ACTIONS[key]) return { run: ACTIONS[key], action: true, id };
  }
  return null;
}

/** Answers everything under /api/hub. */
export async function handleHub(req, res, url, ip) {
  const reply = (status, body) => sendJson(res, status, body, { 'X-Hub-Version': HUB_VERSION });
  const raw = ['GET', 'HEAD'].includes(req.method) ? '' : (await readRaw(req, 5 * 1024 * 1024)).toString('utf8');
  const path = url.pathname.replace(/^\/api\/hub\/?/, '');
  if (!appKey()) return reply(503, { error: "This app's Tavvi.app app key isn't set yet (Settings, Site settings)." });
  if (!verifyTavviSignature({ appKey: appKey(), method: req.method, path: req.url, body: raw, header: req.headers['x-tavvi-signature'] })) {
    return reply(401, { error: 'Missing, wrong or old X-Tavvi-Signature.' });
  }
  const version = req.headers['x-hub-version'];
  if (version && version !== HUB_VERSION) return reply(400, { error: `X-Hub-Version ${version} isn't known here: this app speaks version ${HUB_VERSION}.` });
  const found = route(req.method, path);
  if (!found) return reply(404, { error: 'There is nothing at that address in this app.' });
  const actor = readActor(req.headers['x-hub-actor']);
  if (found.action && !actor) return reply(400, { error: 'An action needs X-Hub-Actor: who in the Network Manager asked.' });
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { return reply(400, { error: 'Invalid JSON' }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  try {
    return reply(200, await found.run({ q: url.searchParams, id: found.id, body, actor, ip }));
  } catch (e) {
    if (e instanceof HttpError) return reply(e.status, { error: e.message });
    throw e;
  }
}
