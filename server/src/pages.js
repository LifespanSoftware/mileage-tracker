// The public pages: help, privacy, terms, cookies, accessibility and status. Plain HTML whose only scripts
// are the page counter (client/public/speed.js) and, on forms, the robot check, so they work for anyone without signing in. Pure functions: no database here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { altchaWidget, hiddenFields } from './botcheck.js';

const VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const NETWORK_STATUS_URL = 'https://tavvi.app/status';
export const MESSAGES_URL = 'https://tavvi.app/messages';
export const PAGE_TITLES = { privacy: 'Privacy policy', terms: 'Terms of use', cookies: 'Cookies' };

const CSS = `body{font:16px/1.55 system-ui,sans-serif;margin:0;background:#f6f7f9;color:#1b2430}
main{max-width:46rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1{font-size:1.6rem;margin:.2rem 0 1rem}h2{font-size:1.15rem;margin:1.6rem 0 .4rem}
a{color:#0b5cad}nav.top{margin-bottom:1rem}
footer{border-top:1px solid #d5dae1;margin-top:2.5rem;padding-top:1rem;font-size:.9rem}
footer p{margin:.3rem 0}footer a{margin-right:1rem}img{max-width:100%;height:auto;border-radius:8px}.cta{display:inline-block;background:#0b5cad;color:#fff;padding:.6rem 1.2rem;border-radius:6px;text-decoration:none;margin-right:1rem}.lede{font-size:1.15rem}label{display:block;margin:.8rem 0 .2rem;font-weight:600}
input,textarea{font:inherit;width:100%;box-sizing:border-box;padding:.5rem;border:1px solid #8a94a3;border-radius:6px}
button{font:inherit;margin-top:1rem;padding:.55rem 1.1rem;border:0;border-radius:6px;background:#0b5cad;color:#fff;cursor:pointer}
.ok{color:#116329;font-weight:600}.bad{color:#a40e26;font-weight:600}.note{background:#fff8e1;border:1px solid #e6c34d;padding:.6rem .8rem;border-radius:6px}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.4rem .5rem;border-bottom:1px solid #d5dae1}
@media(prefers-color-scheme:dark){body{background:#12161c;color:#e6e9ee}a{color:#7db7f2}input,textarea{background:#1b2230;color:inherit}.ok{color:#5fd07e}.bad{color:#ff8a9b}footer,td,th{border-color:#334}}`;

/** The foot of every public page (ADMIN_STANDARD.md, Site footer). */
export const footer = (version = VERSION) => `<footer><p><strong>Lifespan Software</strong> · Mileage Tracker</p><p><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/cookies">Cookies</a><a href="/help#contact">Contact</a><a href="/help">Help</a><a href="/accessibility">Accessibility</a><a href="/status">Status</a><span>Version ${esc(version)}</span></p></footer>`;

/** Every public page's frame: skip link, title, the foot. `index: true` lets search engines in (the landing page only). */
export function shell(title, body, { index = false, back = true, description = '', head = '' } = {}) {
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="${index ? 'index, follow' : 'noindex, nofollow'}">${description ? `<meta name="description" content="${esc(description)}">` : ''}<link rel="icon" href="/icon.svg" type="image/svg+xml">${head}<script src="/speed.js" defer></script><title>${esc(title)} · Mileage Tracker</title><style>${CSS}</style></head>
<body><a href="#main" style="position:absolute;left:-999px">Skip to the content</a><main id="main">
${back ? '<nav class="top"><a href="/">← Back to Mileage Tracker</a></nav>' : ''}
<h1>${esc(title)}</h1>${body}
${footer()}
</main></body></html>`;
}

/** Any address the app doesn't have: a friendly page, sent with status 404 so search engines don't keep it. */
export function notFoundPage() {
  return shell('Page not found', '<p>There is nothing at this address. It may have moved, or the link may be wrong.</p><p><a href="/">Go to Mileage Tracker</a> · <a href="/welcome">What is Mileage Tracker?</a> · <a href="/help">Help</a></p>');
}

/** Canonical link, the card shown when the page is shared, and structured data for search engines. */
function sharing({ title, description, url, image, faq }) {
  const data = { '@context': 'https://schema.org', '@graph': [
    { '@type': 'Organization', '@id': 'https://lifespansoftware.com/#org', name: 'Lifespan Software', url: 'https://lifespansoftware.com/' },
    { '@type': 'SoftwareApplication', name: title, description, url, image, applicationCategory: 'BusinessApplication', operatingSystem: 'Web', publisher: { '@id': 'https://lifespansoftware.com/#org' } },
    { '@type': 'FAQPage', mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
  ] };
  const meta = [['og:type', 'website'], ['og:site_name', title], ['og:title', title], ['og:description', description], ['og:url', url], ['og:image', image], ['og:image:alt', title]];
  return `<link rel="canonical" href="${esc(url)}">${meta.map(([p, c]) => `<meta property="${p}" content="${esc(c)}">`).join('')}`
    + `<meta name="twitter:card" content="summary"><script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

/** The public home page: what the app does, how it works, questions, and the sign-up button. */
export function landingPage({ signup, pictures = { icon: '/icon-512.png', log: '/welcome-log.png', journeys: '/welcome-journeys.png', report: '/welcome-report.png' }, base = '' }) {
  const cta = `<a class="cta" href="/signup">${signup ? 'Create an account' : 'Sign up'}</a> <a href="/">Sign in</a>`;
  const description = 'Log business journeys and fuel on your phone and make your mileage claim in a minute. Works offline.';
  const faq = [
    ['Does it work without a signal?', 'Yes. Journeys and fuel are saved on your phone first and sync when you are online again.'],
    ['What can I claim?', 'It works out your business miles at the pence (or cents) per mile you set for each period, and builds a monthly claim as a PDF or CSV.'],
    ['Can I scan fuel receipts?', 'Yes. Photograph the receipt and the app reads the date, amount and litres for you to check.'],
    ['Who can see my journeys?', 'You, and the administrator of the installation. You can download or delete everything from Settings.'],
    ['Does it cost anything?', 'Nothing is sold here and there are no adverts.'],
  ];
  return shell('Mileage Tracker', `
<p class="lede">Log business journeys and fuel on your phone, then make your mileage claim in a minute.</p>
<p>${cta}</p>
<h2>What it does</h2>
<ul><li>Log a journey with the miles, or the start and end of the odometer.</li><li>Keep fuel purchases with a photo of the receipt.</li><li>Set your rate per mile for each period, for as many vehicles as you drive.</li><li>Make the month's claim as a PDF or CSV.</li></ul>
<p><img src="${esc(pictures.log)}" alt="The Log screen, where a journey is entered" width="320" height="693" loading="lazy"> <img src="${esc(pictures.journeys)}" alt="The list of journeys" width="320" height="693" loading="lazy"> <img src="${esc(pictures.report)}" alt="A monthly claim report" width="320" height="693" loading="lazy"></p>
<h2>How it works</h2>
<ol><li><strong>Sign up</strong> and confirm your email address.</li><li><strong>Log</strong> each journey as you go. It works offline.</li><li><strong>Claim</strong>: open Report, pick the month, and send the PDF.</li></ol>
<h2>Questions and answers</h2>
${faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}
<p>${cta}</p>`, { index: true, back: false, description, head: base ? sharing({ title: 'Mileage Tracker', description, url: `${base}/welcome`, image: new URL(pictures.icon, base).href, faq }) : '' });
}

/** The sign-up form. `mode` is 'open' or 'approval'; `notice` is a message above the form. */
export function signupPage({ mode, notice = '', values = {} }) {
  if (mode === 'closed' || mode === 'invite') {
    return shell('Create an account', `<p>${mode === 'closed' ? 'New accounts are not being made right now.' : 'Accounts here are made by invitation. Ask the administrator to invite you; you will get an email with a link.'}</p><p><a href="/">Sign in</a> · <a href="/help#contact">Contact us</a></p>`);
  }
  const v = (k) => esc(values[k] || '');
  return shell('Create an account', `${notice ? `<p class="note" role="status">${notice}</p>` : ''}
<p>${mode === 'approval' ? 'After you confirm your email address, an administrator approves new accounts before you can sign in.' : 'You will get an email with a link to confirm your address, then you can sign in.'}</p>
<form method="post" action="/signup"><label for="n">Your name</label><input id="n" name="name" maxlength="100" autocomplete="name" value="${v('name')}">
<label for="e">Email address</label><input id="e" name="email" type="email" required maxlength="200" autocomplete="email" value="${v('email')}">
<label for="p">Password (at least 8 characters)</label><input id="p" name="password" type="password" required minlength="8" maxlength="200" autocomplete="new-password">
<label class="check"><input type="checkbox" name="reminder" value="1" style="width:auto"> Email me a reminder at the start of each month to make my claim</label>
${hiddenFields()}${altchaWidget()}
<button type="submit">Create account</button></form>
<p>Already have an account? <a href="/">Sign in</a>. By creating one you agree to the <a href="/terms">terms</a> and the <a href="/privacy">privacy policy</a>.</p>`);
}

export const signupDonePage = () => shell('Check your email', '<p class="ok">If that address can be used, we have sent a link to confirm it. It works for 24 hours.</p><p>Nothing arrived? Look in your spam folder, or <a href="/help#contact">contact us</a>.</p>');

/** Shown after following the link in the sign-up email. A button posts it, so a mail scanner opening the link doesn't use it up. */
export function confirmPage({ token, state, message = '' }) {
  if (state === 'form') return shell('Confirm your email address', `<form method="post" action="/confirm"><input type="hidden" name="token" value="${esc(token)}"><p>One more step.</p><button type="submit">Confirm my email address</button></form>`);
  return shell(state === 'done' ? 'Email address confirmed' : 'Link not working', `<p class="${state === 'done' ? 'ok' : 'bad'}">${esc(message)}</p><p><a href="/">${state === 'done' ? 'Sign in' : 'Back to Mileage Tracker'}</a></p>`);
}

/** The page a "Stop these emails" link opens. `done` after the button (or a mail program's one click) was used. */
export function unsubscribePage({ valid, done, label, query }) {
  if (!valid) return shell('Link not working', '<p class="bad">That link is not valid. You can change your emails in Settings → Help and your data.</p>');
  if (done) return shell('You are unsubscribed', `<p class="ok">We will not send "${esc(label)}" again. You can turn it back on in Settings → Help and your data.</p>`);
  return shell('Stop these emails?', `<form method="post" action="/unsubscribe?${esc(query)}"><p>Stop: ${esc(label)}</p><button type="submit">Stop these emails</button></form>`);
}

export function helpPage({ version }) {
  return shell('Help', `
<h2>Logging journeys</h2><p>On the Log tab, choose the date, enter the miles (or the start and end odometer) and save. Journeys sync to your other devices when you are online, and everything keeps working without a connection.</p>
<h2>Fuel and receipts</h2><p>On Fuel, add a purchase and photograph the receipt. The app reads the date, amount and litres for you to check before saving.</p>
<h2>Rates and reports</h2><p>Rates holds your pence (or cents) per mile for each period. Report builds the claim for a month or claim period as a PDF or CSV.</p>
<h2>Signing in</h2><p>Your administrator creates your account. If the sign-in screen offers "Sign in with Tavvi.app Account", one account works for every Lifespan Software app. If "Forgot your password?" is on, it emails you a link; otherwise ask your administrator to reset it. Two-step sign-in and passkeys are under Settings.</p>
<h2>Your data</h2><p>Settings → Help and your data lets you download everything the app keeps about you, or delete your account, without asking anyone.</p>
<h2 id="contact">Get in touch</h2>
<p>Signed in, use Settings → Help and your data for "Report a problem" and "Suggest an idea". Replies to messages sent through the app can also be read at <a href="${MESSAGES_URL}">tavvi.app → Messages</a>.</p>
<form method="post" action="/contact"><label for="n">Your name</label><input id="n" name="name" maxlength="100" autocomplete="name">
<label for="e">Your email address</label><input id="e" name="email" type="email" required maxlength="200" autocomplete="email">
<label for="m">Your message</label><textarea id="m" name="message" rows="5" required maxlength="4000"></textarea>
${hiddenFields()}${altchaWidget()}<button type="submit">Send message</button></form>
<p class="muted">Version ${esc(version)}. <a href="/status">Is it working right now?</a></p>`);
}

export function thanksPage(ok, text) {
  return shell(ok ? 'Message sent' : 'Message not sent', `<p class="${ok ? 'ok' : 'bad'}">${esc(text)}</p><p><a href="/help">Back to Help</a></p>`);
}

export const DEFAULT_LEGAL = {
  privacy: `<h2>What we keep</h2><p>Mileage Tracker keeps your account (username, name, optional email address, and the way you sign in), the journeys, fuel purchases, receipt photos, vehicles and rates you enter, and a record of when you signed in and from which device.</p>
<h2>Why</h2><p>To work out your mileage claims and keep them on your devices. Nothing is used for advertising and nothing is sold.</p>
<h2>Page visits and page speed</h2><p>We count how often each kind of page is opened, whether on a phone or a computer, whether from another site, and how quickly it appeared, as daily totals. No cookie, IP address, account or page address is kept with them, and browsers that ask not to be tracked are not counted. Speed totals are deleted after 90 days and visit totals after about 13 months.</p>
<h2>Who sees it</h2><p>You, and the administrator of this installation. If your administrator turned on reading receipts with AI, the photo you choose is sent to an AI provider through the Knowledge Bank for that one request.</p>
<h2>Your rights</h2><p>Download everything about you, or delete your account, from Settings → Help and your data. To ask anything else, <a href="/help">contact us</a>.</p>`,
  terms: `<h2>Using Mileage Tracker</h2><p>Mileage Tracker helps you record journeys and fuel and prepare mileage claims. You are responsible for checking that the figures are right before you submit a claim.</p>
<h2>Your account</h2><p>Keep your password private. Tell your administrator if you think someone else has used your account.</p>
<h2>No guarantee</h2><p>The service is provided as it is. Keep your own copy of anything you cannot afford to lose; the app backs up the server each day, but that is not a promise.</p>`,
  cookies: `<p>Mileage Tracker keeps what it needs on your device so you stay signed in and can work offline: a sign-in token and your data in the browser's local storage. If you sign in with a Tavvi.app account, cookies that last a few minutes keep that sign-in yours. It sets no advertising or analytics cookies, so there is no consent banner to answer.</p>`,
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
