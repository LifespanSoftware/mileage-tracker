// To-do and ideas, as the Network Manager sees them (HUB_INTEGRATION.md section 2): Claude's suggestions, the owner's own
// to-dos added there, and ideas people sent from the app. An idea a person sent keeps its place in support_messages, so
// its id is a UUID; the others are numbers.
import { query } from './db.js';
import { queueEvent } from './outbox.js';
import { feedback } from './knowledgebank.js';

export const TODO_STATUSES = ['new', 'added', 'done', 'dismissed'];
export const PRIORITIES = ['low', 'normal', 'high'];
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const FROM_MESSAGE = { new: 'new', waiting: 'new', answered: 'added', closed: 'done' };
const TO_MESSAGE = { new: 'new', added: 'answered', done: 'closed', dismissed: 'closed' };

export const suggestionTodo = (s) => ({
  id: String(s.id), kind: s.kind === 'todo' ? 'todo' : 'idea', title: s.title, notes: s.detail, priority: s.priority, status: s.status,
  me_too: 0, suggested_by: s.suggested_by, created_at: s.created_at, updated_at: s.updated_at,
});
export const ideaTodo = (m) => ({
  id: m.id, kind: 'idea', title: m.text.split('\n')[0].slice(0, 120), notes: m.text, priority: 'normal', status: FROM_MESSAGE[m.status] || 'new',
  me_too: m.me_too, suggested_by: m.name || m.email || 'someone using the app', created_at: m.created_at, updated_at: m.created_at,
});

export async function listTodo(status) {
  const [s, m] = await Promise.all([
    query('SELECT * FROM suggestions ORDER BY id DESC LIMIT 300'),
    query("SELECT * FROM support_messages WHERE kind='idea' ORDER BY created_at DESC LIMIT 300"),
  ]);
  return [...s.rows.map(suggestionTodo), ...m.rows.map(ideaTodo)]
    .filter((x) => !TODO_STATUSES.includes(status) || x.status === status)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

export async function addTodo({ title, notes, priority, by }) {
  const { rows } = await query("INSERT INTO suggestions (kind, title, detail, priority, suggested_by) VALUES ('todo',$1,$2,$3,$4) RETURNING *", [title, notes, priority, by]);
  const item = suggestionTodo(rows[0]);
  await queueEvent('todo.changed', { ...item, change: 'added' });
  return item;
}

/** Change a to-do or idea. Returns it, or null when there is none with that id. An idea someone sent keeps their words. */
export async function changeTodo(id, { title, notes, priority, status }, change = 'edited') {
  let item;
  if (UUID_RE.test(id)) {
    const { rows } = await query("UPDATE support_messages SET status=COALESCE($2, status) WHERE id=$1 AND kind='idea' RETURNING *", [id, status ? TO_MESSAGE[status] : null]);
    item = rows[0] && ideaTodo(rows[0]);
  } else {
    if (!/^\d{1,15}$/.test(id)) return null;
    const { rows: [before] } = await query('SELECT * FROM suggestions WHERE id=$1', [id]);
    if (!before) return null;
    const { rows } = await query(
      'UPDATE suggestions SET title=COALESCE($2,title), detail=COALESCE($3,detail), priority=COALESCE($4,priority), status=COALESCE($5,status), updated_at=now() WHERE id=$1 RETURNING *',
      [id, title ?? null, notes ?? null, priority ?? null, status ?? null]);
    item = suggestionTodo(rows[0]);
    // Taking up or turning down what Claude suggested is what the Knowledge Bank learns from.
    if (before.kind !== 'todo' && status !== before.status && ['added', 'dismissed'].includes(status)) {
      feedback(`Suggestion for Mileage Tracker: ${before.title}. ${before.detail || ''}`.trim(), status === 'added', { topic: 'suggestions' });
    }
  }
  if (item) await queueEvent('todo.changed', { ...item, change });
  return item || null;
}
