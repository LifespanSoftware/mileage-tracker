// A speed check of the main pages at phone size, so a change that makes one slow or jumpy is seen before it goes live, and
// that a real page load reaches the totals. The limits are Core Web Vitals' own "good" limits, plus the script a first visit
// downloads. The machine has no slow network, so this catches big mistakes; what people really get is on the Status page.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.env.BASE;
const MAX = { lcp: 2500, cls: 0.1, scriptKb: 1500 };
const browser = await chromium.launch();
// The counter leaves automated browsers out, so this one says it's an ordinary phone.
const phone = { viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36' };
const failures = [];
const reports = [];

async function open(options = {}, setup = () => { Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }); }) {
  const context = await browser.newContext({ ...phone, ...options });
  await context.addInitScript(setup);
  const page = await context.newPage();
  page.on('request', (r) => { if (r.url().endsWith('/api/public/visit')) reports.push(r.postDataJSON()); });
  return page;
}

try {
  for (const path of ['/', '/welcome', '/signup', '/help', '/privacy', '/status']) {
    const page = await open();
    await page.goto(BASE + path, { waitUntil: 'load' });
    await page.waitForTimeout(1500);
    const seen = await page.evaluate(() => new Promise((done) => {
      let lcp = 0, cls = 0;
      new PerformanceObserver((l) => l.getEntries().forEach((e) => { lcp = e.startTime; })).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((l) => l.getEntries().forEach((e) => { cls += e.value; })).observe({ type: 'layout-shift', buffered: true });
      const own = performance.getEntriesByType('resource').filter((r) => new URL(r.name).origin === location.origin && /\.js$/.test(r.name));
      setTimeout(() => done({ lcp: Math.round(lcp), cls: Math.round(cls * 1000) / 1000, scriptKb: Math.round(own.reduce((n, r) => n + r.decodedBodySize, 0) / 1024) }), 300);
    }));
    const over = Object.keys(MAX).filter((k) => seen[k] > MAX[k]);
    if (!seen.lcp) over.push('nothing was painted');
    if (over.length) failures.push(`${path}: ${over.join(', ')}`);
    console.log(`${over.length ? 'FAIL' : 'PASS'} ${path.padEnd(9)} largest paint ${seen.lcp} ms, layout shift ${seen.cls}, script ${seen.scriptKb} KB`);
    await page.goto('about:blank');   // leaving the page sends how fast it was
    await page.context().close();
  }
  assert.deepEqual(failures, [], 'the main pages are quick and steady');

  const token = (await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin@example.com', password: process.env.ADMIN_PASSWORD }) })).json()).token;
  const totals = await (await fetch(`${BASE}/api/admin/visitors`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const landing = totals.pages.find((p) => p.page === 'landing' && p.device === 'phone');
  assert.equal(landing?.visits, 1, 'the visit is counted');
  assert.equal(landing.lcp?.loads, 1, 'and how fast it was');
  assert.equal(totals.pages.find((p) => p.page === 'info')?.visits, 2, 'legal and status pages are counted together');
  console.log('PASS a real page load reaches the totals');

  reports.length = 0;
  const private_ = await open({}, () => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true });
  });
  await private_.goto(`${BASE}/welcome`);
  await private_.waitForTimeout(500);
  await private_.goto('about:blank');
  assert.deepEqual(reports, [], 'a browser that asks not to be tracked sends nothing');
  console.log('PASS a browser that asks not to be tracked is not counted\n\nALL PASSED');
} catch (e) {
  console.error(`\nFAILED: ${e.stack || e}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
