// Admin alerts: a bell on Settings for admins, and an email to the addresses on Site settings
// ("Send alerts to") for anything more than information. Raised for new or returning errors (errors.js),
// a nearly full disk, an overdue backup, unreadable saved keys (the hourly check in jobs.js) and updates.
import { query } from './db.js';
import { setting } from './settings.js';
import { appUrl, sendBranded, smtpConfigured } from './mail.js';

const KEEP = 200;

/** Raise an alert. Never throws: an alert must not break what raised it. */
export async function raiseAlert({ key, level = 'warn', title, detail = '', page = 'status' }) {
  try {
    const { rows: [open] } = await query(
      "SELECT id FROM alerts WHERE key=$1 AND read_at IS NULL AND created_at > now() - interval '1 day' ORDER BY id DESC LIMIT 1", [key]);
    if (open) {
      await query('UPDATE alerts SET repeats=repeats+1, detail=$2 WHERE id=$1', [open.id, String(detail).slice(0, 1000)]);
      return null;
    }
    const { rows: [alert] } = await query(
      'INSERT INTO alerts (key, level, title, detail, page) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [key, level, String(title).slice(0, 200), String(detail).slice(0, 1000), page]);
    await query('DELETE FROM alerts WHERE id <= (SELECT id FROM alerts ORDER BY id DESC OFFSET $1 LIMIT 1)', [KEEP]);
    if (level !== 'info') await emailAlert(alert);
    return alert;
  } catch (e) {
    console.error('Could not raise an alert:', e.message);
    return null;
  }
}

async function emailAlert(alert) {
  const to = (setting('ALERT_EMAIL') || '').trim();
  if (!to || !smtpConfigured()) return;
  try {
    await sendBranded({
      to, subject: `Mileage Tracker: ${alert.title}`, heading: alert.title,
      paragraphs: [...(alert.detail ? [alert.detail] : []), ...(appUrl() ? [`See ${appUrl()}/#${alert.page}`] : [])],
      reason: 'You get it because your address is under "Send alerts to" on Site settings.',
    });
    await query('UPDATE alerts SET emailed_at=now() WHERE id=$1', [alert.id]);
  } catch (e) {
    // Not logged as an error: that would raise another alert, and email it.
    console.error('Could not email an alert:', e.message);
  }
}

export const alertOut = (a) => ({
  id: Number(a.id), level: a.level, title: a.title, detail: a.detail, page: a.page, repeats: a.repeats,
  createdAt: a.created_at, read: !!a.read_at, emailed: !!a.emailed_at,
});
export async function unreadAlerts() {
  const { rows: [r] } = await query('SELECT count(*)::int AS n FROM alerts WHERE read_at IS NULL');
  return r.n;
}
