// The public pages as pure functions (no database): nothing here needs a server.
import { shell, notFoundPage, landingPage, signupPage, footer, helpPage, legalPage, statusPage, accessibilityPage, cleanHtml, DEFAULT_LEGAL, NETWORK_STATUS_URL, MESSAGES_URL } from '../src/pages.js';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

ok(!shell('A <b>', '').includes('<b>'), 'titles are escaped');
ok(shell('x', '').includes('noindex'), 'pages stay out of search');
for (const l of ['/help', '/help#contact', '/privacy', '/terms', '/cookies', '/accessibility', '/status']) ok(shell('x', '').includes(`href="${l}"`), `footer links to ${l}`);
ok(footer('7.8.9').includes('Lifespan Software') && footer('7.8.9').includes('Version 7.8.9'), 'footer names Lifespan Software and shows the version');
ok(notFoundPage().includes('Page not found') && notFoundPage().includes('noindex'), 'the 404 page is friendly and not indexed');
ok(landingPage({ signup: true }).includes('href="/signup"') && landingPage({ signup: false }).includes('href="/signup"') && landingPage({ signup: true }).includes('index, follow'), 'the landing page has a sign-up button and may be indexed');
ok((landingPage({ signup: true }).match(/<h1/g) || []).length === 1 && (signupPage({ mode: 'open' }).match(/<h1/g) || []).length === 1, 'each page has one main heading');
ok(!signupPage({ mode: 'invite' }).includes('type="password"') && signupPage({ mode: 'open' }).includes('type="password"'), 'the sign-up form only shows when sign-up is open');
ok(helpPage({ version: '9.9.9' }).includes('action="/contact"') && helpPage({ version: '9.9.9' }).includes(MESSAGES_URL), 'help has the contact form and the Messages link');
for (const k of ['privacy', 'terms', 'cookies']) ok(legalPage(k, null).includes(DEFAULT_LEGAL[k].slice(0, 30)), `${k} falls back to the built-in text`);
const doc = { version: '2026.12', effective: '2026-12-20', html: '<p>Hello</p><script>alert(1)</script><a href="javascript:x" onclick="y()">z</a>' };
const out = legalPage('privacy', doc);
ok(out.includes('Hello') && out.includes('2026.12') && out.includes('2026-12-20'), 'published copy shows with its version and date');
ok(!/alert\(1\)|onclick|javascript:/i.test(out), 'scripts, handlers and javascript: links are removed from published copy');
ok(cleanHtml('<style>a{}</style><b>ok</b>') === '<b>ok</b>', 'style tags are removed');
ok(accessibilityPage().includes('WCAG'), 'accessibility statement mentions WCAG');
const st = (state) => statusPage({ state, checkedAt: '2026-12-20T10:00:00Z', checks: [{ name: 'Signing in', ok: state === 'ok' }], announcements: [{ text: 'Back <soon>', level: 'info' }], maintenance: null });
ok(st('ok').includes('Everything is working') && st('ok').includes(NETWORK_STATUS_URL), 'status ok links to the network status');
ok(st('problem').includes('Not working') && st('maintenance').includes('maintenance'), 'status shows problems and maintenance');
ok(st('ok').includes('Back &lt;soon&gt;') && !/error|stack/i.test(st('ok')), 'announcements are escaped and no error text appears');
console.log(fails ? `\n${fails} FAILED` : '\nAll page checks passed');
process.exit(fails ? 1 : 0);
