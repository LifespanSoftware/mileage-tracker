// The rules for blocking and deleting someone, shared by the app's own Users screen, Delete my account and the Network
// Manager (hub.js "people").
import { query } from './db.js';
import { HttpError } from './http.js';
import { audit } from './audit.js';
import { deleteReportObject } from './backup.js';

/** The made-up people the automatic checks use (feature-checks.js): there for a second or two, then deleted. */
export const CHECK_PERSON = 'automatic-check-';

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function findUser(id) {
  if (!UUID_RE.test(id)) throw new HttpError(404, 'User not found');
  const { rows } = await query('SELECT * FROM users WHERE id=$1', [id]);
  if (!rows[0]) throw new HttpError(404, 'User not found');
  return rows[0];
}

/** Whether they are the one active admin, who can't be blocked, deleted or made an ordinary user. */
export async function isLastAdmin(u) {
  if (!u.is_admin || !u.is_active) return false;
  const { rows } = await query('SELECT count(*)::int AS n FROM users WHERE is_admin AND is_active AND id <> $1', [u.id]);
  return rows[0].n === 0;
}

/** Block someone (signed out everywhere, their data stays) or let them sign in again. */
export async function setBlocked(id, blocked, actor, ip) {
  const u = await findUser(id);
  if (u.is_active !== blocked) return u; // it's already so
  if (blocked && (await isLastAdmin(u))) throw new HttpError(409, 'There must always be at least one active admin');
  if (!blocked && u.tavvi_blocked) throw new HttpError(409, 'Their Tavvi.app account is blocked. Unblock it in Network Manager → Accounts.');
  const { rows } = await query(
    'UPDATE users SET is_active=$2, token_version=token_version + CASE WHEN $2 THEN 0 ELSE 1 END, updated_at=now() WHERE id=$1 RETURNING *', [u.id, !blocked]);
  await audit(actor, 'user.update', { target: u.username, detail: { changes: [blocked ? 'sign-in blocked' : 'sign-in allowed'] }, ip });
  return rows[0];
}

/** Delete someone and everything of theirs: the saved report files and the screenshots they sent go too. */
export async function deleteUser(u) {
  const { rows: archives } = await query('SELECT object_key FROM report_archives WHERE user_id=$1', [u.id]);
  await query('DELETE FROM support_screenshots WHERE message_id IN (SELECT id FROM support_messages WHERE user_id=$1)', [u.id]);
  // Every table points at users with ON DELETE CASCADE; their messages stay, unlinked.
  await query('DELETE FROM users WHERE id=$1', [u.id]);
  await query('DELETE FROM plan_people WHERE tavvi_sub=$1', [u.tavvi_sub]);
  for (const a of archives) await Promise.resolve(deleteReportObject(a.object_key)).catch(() => {});
}
