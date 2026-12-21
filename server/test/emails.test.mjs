// Pure checks (no server): the email template, unsubscribe links, bot-check stamps and the email authentication verdict.
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-test';
const { renderEmail, unsubscribeLink, checkUnsubscribe, unsubscribeHeaders, prefOn } = await import('../src/emails.js');
const { judge, DMARC_START, checkEmailAuth } = await import('../src/emailauth.js');
const { formStamp, inspectFields, MIN_FILL_MS } = await import('../src/botcheck.js');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// Branded emails
const e = renderEmail({ heading: 'Hello <b>', paragraphs: ['One', 'Two & three'], button: { label: 'Go', url: 'https://x.test/a?b=1&c=2' }, reason: 'You asked.', appUrl: 'https://x.test' });
ok(e.text.includes('Hello <b>') && e.text.includes('Go: https://x.test/a?b=1&c=2'), 'plain-text part has the heading and the link');
ok(!e.html.includes('<b>') && e.html.includes('Two &amp; three') && e.html.includes('href="https://x.test/a?b=1&amp;c=2"'), 'html part escapes text');
ok(e.html.includes('icon-192.png') && e.html.includes('Mileage Tracker') && /#0b5cad/.test(e.html), 'html part has the logo and colours');
ok(/Sent by Lifespan Software/.test(e.text) && /You asked\./.test(e.html) && /cannot be switched off/.test(e.text), 'footer says who sent it, why, and that it cannot be stopped');
const link = unsubscribeLink('https://x.test', '11111111-1111-1111-1111-111111111111', 'reminder');
const u = renderEmail({ heading: 'h', reason: 'r', unsubscribeUrl: link });
ok(u.text.includes(link) && u.html.includes('Stop these emails') && !/cannot be switched off/.test(u.text), 'a non-essential email carries its unsubscribe link');
const q = new URL(link).searchParams;
ok(checkUnsubscribe(q.get('u'), q.get('k'), q.get('s')), 'a signed unsubscribe link checks out');
ok(!checkUnsubscribe(q.get('u'), q.get('k'), 'x' + q.get('s').slice(1)) && !checkUnsubscribe('22222222-2222-2222-2222-222222222222', 'reminder', q.get('s')), 'a changed or borrowed link does not');
const h = unsubscribeHeaders(link);
ok(h['List-Unsubscribe'] === `<${link}>` && h['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click', 'List-Unsubscribe headers are one-click');
ok(prefOn({}, 'reminder') === false && prefOn({ reminder: true }, 'reminder') === true, 'the reminder is off until switched on');

// Email authentication
const none = judge('example.com', { spf: [], dmarc: [], dkim: [] });
ok(!none.allGood && none.checks.every((c) => !c.ok) && none.checks[2].detail.includes(DMARC_START('example.com')), 'missing records are named, with the DMARC record to start from');
const good = judge('example.com', { spf: ['v=spf1 include:mail.example ~all'], dmarc: ['v=DMARC1; p=quarantine; rua=mailto:a@example.com'], dkim: [{ selector: 's1', record: 'v=DKIM1; k=rsa; p=ABC' }] });
ok(good.allGood, 'SPF, DKIM and DMARC at quarantine pass');
const mon = judge('example.com', { spf: ['v=spf1 ~all'], dmarc: ['v=DMARC1; p=none; rua=mailto:a@example.com'], dkim: [{ selector: 's1', record: 'v=DKIM1; p=ABC' }] });
ok(mon.checks.find((c) => c.name === 'DMARC').ok && !mon.checks.find((c) => c.name === 'DMARC policy').ok, 'p=none is flagged as not yet enforced');
const fake = { resolveTxt: async (name) => { if (name === 'example.com') return [['v=spf1 ', '~all']]; if (name === '_dmarc.example.com') return [['v=DMARC1; p=reject']]; if (name === 's1._domainkey.example.com') return [['v=DKIM1; p=Z']]; throw new Error('ENOTFOUND'); } };
const looked = await checkEmailAuth(fake, 'example.com');
ok(looked.allGood && looked.domain === 'example.com', 'records are read from DNS (split strings joined)');
ok((await checkEmailAuth(fake, '')).checks.length === 0, 'with no From address there is nothing to look up');

// Bot protection (no bank set up, so the ALTCHA step is skipped and the second layer decides)
const now = Date.now();
const f = async (o) => inspectFields(o, now);
ok((await f({ t: formStamp(now - 10000) })).ok, 'a form that took ten seconds passes');
ok((await f({ t: formStamp(now - 10000), website: 'http://spam' })).reason === 'honeypot', 'the hidden field refuses a bot');
ok((await f({ t: formStamp(now - 500) })).reason === 'too fast', `under ${MIN_FILL_MS / 1000} seconds is too fast`);
ok((await f({ t: `${now - 10000}.forged` })).ok === false && (await f({})).ok === false, 'a forged or missing time stamp is refused');
ok((await f({ t: formStamp(now - 2 * 86400000) })).reason === 'form too old', 'a form older than a day is refused');
console.log(fails ? `\n${fails} FAILED` : '\nAll email checks passed');
process.exit(fails ? 1 : 0);
