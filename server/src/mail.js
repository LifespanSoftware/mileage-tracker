// Outgoing email over SMTP. Only password reset (and the test on Site settings) uses it; with no SMTP host
// that feature is simply off. Settings come from Site settings in the app, else the environment.
import { setting } from './settings.js';

/** Public address of the app, used to build links in emails. */
export const appUrl = () => (setting('APP_URL') || '').trim().replace(/\/+$/, '');
export const mailConfigured = () => !!(setting('SMTP_HOST') && /^https?:\/\//.test(appUrl()));
/** Enough to send a test email, even before the site address is set. */
export const smtpConfigured = () => !!setting('SMTP_HOST');

let transport = null;
let transportFor = '';
async function getTransport() {
  const port = Number(setting('SMTP_PORT') || 587);
  const secure = setting('SMTP_SECURE') ? setting('SMTP_SECURE') === 'true' : port === 465;
  const user = setting('SMTP_USER');
  const config = { host: setting('SMTP_HOST'), port, secure, auth: user ? { user, pass: setting('SMTP_PASS') || '' } : undefined };
  const key = JSON.stringify(config);
  if (!transport || key !== transportFor) {
    const { default: nodemailer } = await import('nodemailer');
    transport = nodemailer.createTransport({ ...config, connectionTimeout: 15000, greetingTimeout: 15000 });
    transportFor = key;
  }
  return transport;
}

let working = true;
/** False once the mail server couldn't be reached or refused the sign-in, until an email goes through again. For /status. */
export const mailWorking = () => working;
const SERVER_FAULTS = ['EAUTH', 'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS'];

/** `html` and `headers` (like List-Unsubscribe) are optional; renderEmail (emails.js) makes the text and html together. */
export async function sendMail({ to, subject, text, html, headers }) {
  const t = await getTransport();
  const mail = { from: setting('SMTP_FROM') || setting('SMTP_USER') || 'mileage@localhost', to, subject, text, ...(html ? { html } : {}), ...(headers ? { headers } : {}) };
  try {
    await t.sendMail(mail);
    working = true;
  } catch (e) {
    if (SERVER_FAULTS.includes(e.code)) working = false;   // not one address being refused
    throw e;
  }
}

import { renderEmail } from './emails.js';
/** Send a branded email (emails.js): `content` is renderEmail's input. */
export function sendBranded({ to, subject, headers, ...content }) {
  return sendMail({ to, subject, headers, ...renderEmail({ ...content, appUrl: appUrl() }) });
}
