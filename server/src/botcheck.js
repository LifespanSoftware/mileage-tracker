// Bot protection for the public forms (ADMIN_STANDARD.md, Bot protection): the bank's ALTCHA (HUB_INTEGRATION.md,
// "Spam protection: ALTCHA, run by the bank"), then a hidden honeypot, a minimum fill time and a limit per address.
// No third-party service. With no Knowledge Bank set up there is no ALTCHA, and the second layer still applies.
import crypto from 'node:crypto';
import { config } from './knowledgebank.js';
import { limitAttempts } from './ratelimit.js';

export const WIDGET_URL = process.env.ALTCHA_WIDGET_URL || 'https://cdn.tavvi.app/altcha/altcha-3.9.0.min.js';
export const CHALLENGE_URL = process.env.ALTCHA_CHALLENGE_URL || 'https://api.tavvi.app/v1/altcha/challenge';
export const MIN_FILL_MS = 3000;
export const MAX_AGE_MS = 24 * 3600 * 1000;
const secret = () => process.env.JWT_SECRET || 'dev-secret';
const mac = (ts) => crypto.createHmac('sha256', secret()).update(`form:${ts}`).digest('base64url').slice(0, 24);

/** A signed time stamp for a hidden field, made when the form is drawn: how long the form took is checked from it. */
export const formStamp = (now = Date.now()) => `${now}.${mac(now)}`;

/** The ALTCHA widget markup for a form, or '' when no bank is set up. */
export const altchaWidget = () => (config()
  ? `<script src="${WIDGET_URL}" defer></script><altcha-widget challenge="${CHALLENGE_URL}" name="altcha" auto="onfocus" configuration='{"hideFooter":true}'></altcha-widget>`
  : '');

/** The same widget for a form inside the app: its script and challenge addresses, or null when no bank is set up. */
export const altchaForApp = () => (config() ? { script: WIDGET_URL, challenge: CHALLENGE_URL } : null);

/** The hidden honeypot and time stamp fields (the honeypot is hidden with a style, so a person never fills it in). */
export const hiddenFields = () => `<div style="position:absolute;left:-9999px" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div><input type="hidden" name="t" value="${formStamp()}">`;

/** Ask the bank whether an ALTCHA answer is good. Each answer works once. Unreachable counts as failed. */
export async function verifyAltcha(payload, form) {
  const c = config();
  if (!c) return { ok: true, skipped: true };
  try {
    const r = await fetch(`${c.url}/v1/altcha/verify`, {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${c.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ payload: String(payload || ''), form }),
    });
    const j = await r.json().catch(() => ({}));
    return j.ok === true ? { ok: true } : { ok: false, reason: j.reason || `bank answered ${r.status}` };
  } catch (e) {
    return { ok: false, reason: `bank not reachable: ${e.message}` };
  }
}

/**
 * Check one form submission. `fields` has the form's `website`, `t` and `altcha`. Returns { ok: true } or
 * { ok: false, reason }. Callers answer a refusal exactly as they answer success, so a bot learns nothing.
 * Throws the 429 from the per-address limit.
 */
export function inspectFields(fields, now = Date.now()) {
  if (String(fields.website || '').trim()) return { ok: false, reason: 'honeypot' };
  const [ts, sig] = String(fields.t || '').split('.');
  const age = now - Number(ts);
  if (!ts || !sig || sig !== mac(ts) || !Number.isFinite(age)) return { ok: false, reason: 'no time stamp' };
  if (age < MIN_FILL_MS) return { ok: false, reason: 'too fast' };
  if (age > MAX_AGE_MS) return { ok: false, reason: 'form too old' };
  return { ok: true };
}

export async function checkForm({ fields, ip, form, now = Date.now(), perHour = 10 }) {
  await limitAttempts(`form:${form}:${ip}`, { windowMs: 3600 * 1000, limit: perHour });
  const second = inspectFields(fields, now);
  if (!second.ok) return second;
  const a = await verifyAltcha(fields.altcha, form);
  if (!a.ok) return { ok: false, reason: `altcha: ${a.reason}` };
  return { ok: true };
}

/** Why a form was refused, kept out of the user's sight but in the log, so a real person who is refused can be found. */
export const noteRefusal = (form, reason, ip) => console.warn(`Form "${form}" refused (${reason}) from ${ip}`);
