// The public pages: help, privacy, terms, cookies, accessibility and status. Plain HTML with no scripts (the
// security policy allows none from outside), so they work for anyone without signing in. Pure functions: no database here.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const NETWORK_STATUS_URL = 'https://tavvi.app/status';
export const MESSAGES_URL = 'https://tavvi.app/messages';
export const PAGE_TITLES = { privacy: 'Privacy policy', terms: 'Terms of use', cookies: 'Cookies' };

const CSS = `body{font:16px/1.55 system-ui,sans-serif;margin:0;background:#f6f7f9;color:#1b2430}
main{max-width:46rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1{font-size:1.6rem;margin:.2rem 0 1rem}h2{font-size:1.15rem;margin:1.6rem 0 .4rem}
a{color:#0b5cad}nav.top{margin-bottom:1rem}
footer{border-top:1px solid #d5dae1;margin-top:2.5rem;padding-top:1rem;font-size:.9rem}
footer a{margin-right:1rem}label{display:block;margin:.8rem 0 .2rem;font-weight:600}
input,textarea{font:inherit;width:100%;box-sizing:border-box;padding:.5rem;border:1px solid #8a94a3;border-radius:6px}
button{font:inherit;margin-top:1rem;padding:.55rem 1.1rem;border:0;border-radius:6px;background:#0b5cad;color:#fff;cursor:pointer}
.ok{color:#116329;font-weight:600}.bad{color:#a40e26;font-weight:600}.note{background:#fff8e1;border:1px solid #e6c34d;padding:.6rem .8rem;border-radius:6px}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.4rem .5rem;border-bottom:1px solid #d5dae1}
@media(prefers-color-scheme:dark){body{background:#12161c;color:#e6e9ee}a{color:#7db7f2}input,textarea{background:#1b2230;color:inherit}.ok{color:#5fd07e}.bad{color:#ff8a9b}footer,td,th{border-color:#334}}`;

/** Every public page's frame: skip link, title, the app's links in the footer. */
export function shell(title, body) {
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)} · Mileage Tracker</title><style>${CSS}</style></head>
<body><a href="#main" style="position:absolute;left:-999px">Skip to the content</a><main id="main">
<nav class="top"><a href="/">← Back to Mileage Tracker</a></nav>
<h1>${esc(title)}</h1>${body}
<footer><a href="/help">Help</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/cookies">Cookies</a><a href="/accessibility">Accessibility</a><a href="/status">Status</a></footer>
</main></body></html>`;
}

export function helpPage({ version }) {
  return shell('Help', `
<h2>Logging journeys</h2><p>On the Log tab, choose the date, enter the miles (or the start and end odometer) and save. Journeys sync to your other devices when you are online, and everything keeps working without a connection.</p>
<h2>Fuel and receipts</h2><p>On Fuel, add a purchase and photograph the receipt. The app reads the date, amount and litres for you to check before saving.</p>
<h2>Rates and reports</h2><p>Rates holds your pence (or cents) per mile for each period. Report builds the claim for a month or claim period as a PDF or CSV.</p>
<h2>Signing in</h2><p>Your administrator creates your account. If "Forgot your password?" is on, it emails you a link; otherwise ask your administrator to reset it. Two-step sign-in and passkeys are under Settings.</p>
<h2>Your data</h2><p>Settings → Help and your data lets you download everything the app keeps about you, or delete your account, without asking anyone.</p>
<h2>Get in touch</h2>
<p>Signed in, use Settings → Help and your data for "Report a problem" and "Suggest an idea". Replies to messages sent through the app can also be read at <a href="${MESSAGES_URL}">tavvi.app → Messages</a>.</p>
<form method="post" action="/contact"><label for="n">Your name</label><input id="n" name="name" maxlength="100" autocomplete="name">
<label for="e">Your email address</label><input id="e" name="email" type="email" required maxlength="200" autocomplete="email">
<label for="m">Your message</label><textarea id="m" name="message" rows="5" required maxlength="4000"></textarea>
<button type="submit">Send message</button></form>
<p class="muted">Version ${esc(version)}. <a href="/status">Is it working right now?</a></p>`);
}

export function thanksPage(ok, text) {
  return shell(ok ? 'Message sent' : 'Message not sent', `<p class="${ok ? 'ok' : 'bad'}">${esc(text)}</p><p><a href="/help">Back to Help</a></p>`);
}

export const DEFAULT_LEGAL = {
  privacy: `<h2>What we keep</h2><p>Mileage Tracker keeps your account (username, name, optional email address, and the way you sign in), the journeys, fuel purchases, receipt photos, vehicles and rates you enter, and a record of when you signed in and from which device.</p>
<h2>Why</h2><p>To work out your mileage claims and keep them on your devices. Nothing is used for advertising and nothing is sold.</p>
<h2>Who sees it</h2><p>You, and the administrator of this installation. If your administrator turned on reading receipts with AI, the photo you choose is sent to an AI provider through the Knowledge Bank for that one request.</p>
<h2>Your rights</h2><p>Download everything about you, or delete your account, from Settings → Help and your data. To ask anything else, <a href="/help">contact us</a>.</p>`,
  terms: `<h2>Using Mileage Tracker</h2><p>Mileage Tracker helps you record journeys and fuel and prepare mileage claims. You are responsible for checking that the figures are right before you submit a claim.</p>
<h2>Your account</h2><p>Keep your password private. Tell your administrator if you think someone else has used your account.</p>
<h2>No guarantee</h2><p>The service is provided as it is. Keep your own copy of anything you cannot afford to lose; the app backs up the server each day, but that is not a promise.</p>`,
  cookies: `<p>Mileage Tracker keeps what it needs on your device so you stay signed in and can work offline: a sign-in token and your data in the browser's local storage. It sets no advertising or analytics cookies, so there is no consent banner to answer.</p>`,
};

/** A legal page: the published copy if there is one, else the built-in text. `doc` is { version, effective, html } or null. */
export function legalPage(kind, doc) {
  const body = doc ? cleanHtml(doc.html) : DEFAULT_LEGAL[kind];
  const stamp = doc ? `<p><small>Version ${esc(doc.version)}, in force from ${esc(String(doc.effective).slice(0, 10))}.</small></p>` : '<p><small>Version 1, 20 December 2026.</small></p>';
  return shell(PAGE_TITLES[kind], stamp + body);
}

/** Published copy is trusted (it comes from the Network Manager) but scripts and handlers are removed anyway. */
export function cleanHtml(html) {
  return String(html || '')
    .replace(/<\s*(script|style|iframe|object|embed)[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '$1="#"');
}

export function accessibilityPage() {
  return shell('Accessibility statement', `
<p>We want Mileage Tracker to be usable by everyone. We aim to meet the Web Content Accessibility Guidelines (WCAG) 2.2 level AA.</p>
<h2>What works</h2><ul><li>Every control can be reached and used with the keyboard, with a visible focus outline.</li><li>Pages use headings, labelled form fields and a "skip to content" link.</li><li>Text meets the contrast ratios, and the app follows your light or dark setting.</li></ul>
<h2>What we know does not meet the guidelines</h2><ul><li>The camera view for photographing receipts needs sight and a steady hand. You can type the fuel details in instead.</li><li>The PDF claim report is generated in the browser and is not tagged for screen readers. The CSV export is plain data and works with them.</li></ul>
<h2>Tell us about a problem</h2><p>If something is hard to use, <a href="/help">contact us</a> and say what you were trying to do. We aim to answer within a few working days.</p>`);
}

/** `status` is { state: 'ok'|'maintenance'|'problem', checkedAt, checks: [{name, ok}], announcements: [{text, level}] }. */
export function statusPage(status) {
  const headline = { ok: ['ok', 'Everything is working.'], maintenance: ['bad', 'Down for maintenance. Your data is safe on your device and syncs afterwards.'], problem: ['bad', 'There is a problem. We are looking into it.'] }[status.state];
  const rows = status.checks.map((c) => `<tr><td>${esc(c.name)}</td><td class="${c.ok ? 'ok' : 'bad'}">${c.ok ? 'Working' : 'Not working'}</td></tr>`).join('');
  const notes = status.announcements.map((a) => `<p class="note">${esc(a.text)}</p>`).join('');
  return shell('Status', `<p class="${headline[0]}">${headline[1]}</p>${notes}<table><tbody>${rows}</tbody></table>
<p><small>Last checked ${esc(new Date(status.checkedAt).toUTCString())}. </small></p>
<p><a href="${NETWORK_STATUS_URL}">Status of every Tavvi.app service</a></p>`);
}
