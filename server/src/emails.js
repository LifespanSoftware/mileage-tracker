// One template for every email Mileage Tracker sends (ADMIN_STANDARD.md, Branded emails): the logo and colours, a
// plain-text part, and a footer that says who sent it, why, and how to stop it. Pure functions, no database.
import crypto from 'node:crypto';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const BRAND = { name: 'Mileage Tracker', colour: '#0b5cad', sender: 'Lifespan Software' };

/**
 * { heading, paragraphs: string[], button?: {label, url}, reason, unsubscribeUrl?, appUrl? }
 * `reason` says why this person got the email. With `unsubscribeUrl` the footer says how to stop it; without,
 * it says the email is part of using the account and can't be switched off.
 */
export function renderEmail({ heading, paragraphs = [], button, reason, unsubscribeUrl, appUrl = '' }) {
  const stop = unsubscribeUrl ? `To stop these emails: ${unsubscribeUrl}` : 'This email is part of using your account, so it cannot be switched off.';
  const text = [
    `${BRAND.name}`, '', heading, '', ...paragraphs.flatMap((p) => [p, '']),
    ...(button ? [`${button.label}: ${button.url}`, ''] : []),
    '--', `Sent by ${BRAND.sender} (${BRAND.name}). ${reason}`, stop, '',
  ].join('\n');
  const logo = appUrl ? `<img src="${esc(appUrl)}/icon-192.png" width="40" height="40" alt="" style="vertical-align:middle;border-radius:8px;margin-right:10px">` : '';
  const html = `<!doctype html><html lang="en-GB"><body style="margin:0;background:#f6f7f9;font-family:system-ui,Arial,sans-serif;color:#1b2430">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:10px;overflow:hidden">
<tr><td style="background:${BRAND.colour};color:#fff;padding:16px 24px;font-size:18px;font-weight:600">${logo}${esc(BRAND.name)}</td></tr>
<tr><td style="padding:24px;font-size:16px;line-height:1.55"><h1 style="font-size:20px;margin:0 0 16px">${esc(heading)}</h1>
${paragraphs.map((p) => `<p style="margin:0 0 14px">${esc(p)}</p>`).join('')}
${button ? `<p style="margin:22px 0"><a href="${esc(button.url)}" style="background:${BRAND.colour};color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block">${esc(button.label)}</a></p><p style="font-size:13px;color:#566">If the button does not work, copy this address into your browser: ${esc(button.url)}</p>` : ''}
</td></tr>
<tr><td style="padding:16px 24px;font-size:13px;color:#566;border-top:1px solid #e1e5ea">Sent by ${esc(BRAND.sender)} (${esc(BRAND.name)}). ${esc(reason)}<br>${unsubscribeUrl ? `<a href="${esc(unsubscribeUrl)}" style="color:#566">Stop these emails</a>` : esc(stop)}</td></tr>
</table></td></tr></table></body></html>`;
  return { text, html };
}

// ───── Unsubscribe links: signed with the server's secret, so no sign-in is needed (one click, as List-Unsubscribe-Post wants) ─────
const secret = () => process.env.JWT_SECRET || 'dev-secret';
const sign = (userId, kind) => crypto.createHmac('sha256', secret()).update(`unsub:${userId}:${kind}`).digest('base64url').slice(0, 32);
export const unsubscribeLink = (appUrl, userId, kind) => `${appUrl}/unsubscribe?u=${encodeURIComponent(userId)}&k=${encodeURIComponent(kind)}&s=${sign(userId, kind)}`;
export function checkUnsubscribe(userId, kind, sig) {
  const want = Buffer.from(sign(userId, kind));
  const got = Buffer.from(String(sig || ''));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
/** Headers that make a mail program show its own "Unsubscribe" button. */
export const unsubscribeHeaders = (url) => ({ 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });

/** Kinds of email a person can switch off (essential ones, like a reset link, are not here). */
export const EMAIL_KINDS = { reminder: { label: 'A reminder at the start of each month to make your claim', default: false } };
export const prefOn = (prefs, kind) => (prefs && typeof prefs[kind] === 'boolean' ? prefs[kind] : EMAIL_KINDS[kind].default);
