// Kept out of search (ADMIN_STANDARD.md → Search engines). Fetches each page the way a crawler first sees it:
// the HTML the server sends, without running any JavaScript, and checks it tells search engines to stay out.
//   BASE=http://localhost:3000 node server/test/search.test.mjs
const B = process.env.BASE || 'http://localhost:3000';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const get = async (path) => {
  const r = await fetch(B + path, { headers: { 'user-agent': GOOGLEBOT }, redirect: 'manual' });
  return { status: r.status, headers: r.headers, text: await r.text() };
};
// The content of every <meta name="robots"> in the page's <head>, in whichever order its attributes come.
const robotsMeta = (html) => {
  const head = (/<head[\s>][\s\S]*?<\/head>/i.exec(html) || [''])[0];
  return [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0])
    .filter((t) => /\bname\s*=\s*["']?robots["']?/i.test(t))
    .map((t) => (/\bcontent\s*=\s*["']([^"']*)["']/i.exec(t) || [, ''])[1].toLowerCase());
};
const noindex = (v) => /\bnoindex\b/.test(v || '') && /\bnofollow\b/.test(v || '');

// The app's pages (the sign-in screen and everything behind it are the one index.html) and the connector's sign-in page.
// (The app keeps its place in the #fragment, so the other addresses are real 404 pages, which also stay out.)
const PAGES = ['/', '/index.html', '/journeys', '/settings', '/reset', '/oauth/authorize', '/signup', '/help'];
for (const path of PAGES) {
  const r = await get(path);
  ok(/text\/html/.test(r.headers.get('content-type') || ''), `${path}: answers with HTML (${r.status})`);
  const metas = robotsMeta(r.text);
  ok(metas.length === 1 && noindex(metas[0]), `${path}: <meta name="robots" content="noindex, nofollow"> in the HTML sent (found ${JSON.stringify(metas)})`);
  ok(noindex(r.headers.get('x-robots-tag')), `${path}: X-Robots-Tag: noindex, nofollow (found ${r.headers.get('x-robots-tag')})`);
}

// Everything else the server answers carries the header too: files, the API, errors.
for (const path of ['/manifest.webmanifest', '/api/health', '/api/auth/me', '/api/nothing-here']) {
  const r = await get(path);
  ok(noindex(r.headers.get('x-robots-tag')), `${path}: X-Robots-Tag: noindex, nofollow (${r.status})`);
}

// The landing page is the one page meant to be found.
const welcome = await get('/welcome');
ok(welcome.status === 200 && !welcome.headers.get('x-robots-tag') && robotsMeta(welcome.text).join() === 'index, follow', '/welcome: open to search engines, with no JavaScript needed');
ok((await get('/nothing-here')).status === 404, 'an unknown address is a real 404');

// robots.txt: only the landing page may be crawled.
const robots = await get('/robots.txt');
ok(robots.status === 200 && /^text\/plain/.test(robots.headers.get('content-type') || ''), 'robots.txt answers as plain text');
const lines = robots.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
ok(lines[0] === 'User-agent: *' && lines.includes('Disallow: /'), `robots.txt says "User-agent: *" and "Disallow: /" (got ${JSON.stringify(lines)})`);
ok(lines.filter((l) => /^allow:/i.test(l)).join() === 'Allow: /welcome', 'robots.txt allows only the landing page');
const head = await fetch(B + '/robots.txt', { method: 'HEAD' });
ok(head.status === 200 && (await head.text()) === '', 'robots.txt answers HEAD without a body');

console.log(fails ? `\n${fails} search check(s) FAILED` : '\nAll search checks passed');
process.exit(fails ? 1 : 0);
