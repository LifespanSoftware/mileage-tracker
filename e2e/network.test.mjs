// In a browser: Sign in with Tavvi.app Account (against a stand-in Tavvi.app), the Tavvi.app settings, and an automatic
// accessibility check (axe, WCAG 2.2 AA) of the public pages and the app's main screens, light and dark.
// run.mjs starts it on a second server with TAVVI_* set.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fakeTavvi } from '../server/test/fake-tavvi.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AXE = require.resolve('axe-core/axe.min.js');
const BASE = process.env.BASE;
const ORIGINS = [new URL(BASE).origin, `http://127.0.0.1:${process.env.TAVVI_PORT}`];
const step = (name) => console.log(`PASS ${name}`);
const browser = await chromium.launch();
const bank = await fakeTavvi({ port: Number(process.env.TAVVI_PORT), key: process.env.TAVVI_APP_KEY, app: BASE });
const problems = [];

async function device(colorScheme = 'light') {
  // axe is put into the page by the test, so the page's own security policy is set aside here (app.test.mjs checks it).
  const context = await browser.newContext({ viewport: { width: 400, height: 850 }, colorScheme, reducedMotion: 'reduce', bypassCSP: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => problems.push(e.message));
  await context.route((url) => !ORIGINS.includes(url.origin), (route) => route.abort());
  return page;
}
async function checkAxe(page, name) {
  await page.addScriptTag({ path: AXE });
  const { violations } = await page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }));
  for (const v of violations) problems.push(`${name}: ${v.id} (${v.help}) ${v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${n.failureSummary?.split('\n')[1]?.trim() || ''}`).join(' | ')}`);
}

try {
  const page = await device();

  // ── First sign-in with a password, then Site settings → Tavvi.app ──
  await page.goto(BASE);
  await page.getByLabel('Email or username').fill('admin@example.com');
  await page.getByLabel('Password').fill(process.env.ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByLabel('Password you were given').fill(process.env.ADMIN_PASSWORD);
  await page.getByLabel('New password', { exact: true }).fill('my-own-secret-99');
  await page.getByLabel('New password again').fill('my-own-secret-99');
  await page.getByRole('button', { name: 'Save password' }).click();
  await page.getByRole('navigation', { name: 'Main' }).waitFor();
  await page.goto(`${BASE}/#site-settings`);
  await page.getByRole('button', { name: 'Test Tavvi.app' }).click();
  await page.getByText('Connected as Mileage Tracker').waitFor();
  await page.getByText(`${BASE}/auth/tavvi/callback`).waitFor();
  step('Site settings: Test Tavvi.app says what is on and which addresses to enter');

  await page.getByRole('heading', { name: 'Network database' }).waitFor();
  await page.getByText('Mileage Tracker runs on its own database').waitFor();
  await page.getByText('Network database is off for this app').waitFor();
  assert.ok(await page.getByRole('button', { name: 'Use the network database' }).isDisabled(), "it can't be used until the Network Manager has made one");
  await checkAxe(page, 'site settings');
  step('Site settings: the network database says what is in use and what is missing');

  // ── An existing account signs in with Tavvi.app: the password here once, then never again ──
  bank.person = { sub: 'admin-1', email: 'admin@example.com', name: 'Ada', amr: ['pwd', 'otp'], role: 'admin' };
  const phone = await device();
  await phone.goto(BASE);
  await phone.getByRole('link', { name: 'Sign in with Tavvi.app Account' }).click();
  await phone.locator('input[type=password]').fill('my-own-secret-99');
  await checkAxe(phone, 'link accounts page');
  await phone.locator('button[type=submit], input[type=submit]').first().click();
  await phone.getByRole('navigation', { name: 'Main' }).waitFor();
  assert.ok(!/tavvi\?code/.test(phone.url()), 'the one-time code leaves the address');
  await phone.goto(`${BASE}/#more`);
  await phone.getByRole('link', { name: 'LoopyKin' }).waitFor();
  await phone.getByLabel('Name').fill('Ada L');
  await phone.getByRole('button', { name: 'Save details' }).click();
  await phone.getByText('Details saved, here and in your Tavvi.app account (LoopyKin too)').waitFor();
  step('Sign in with Tavvi.app Account, Your Lifespan apps, and a name saved to both');

  // ── Paid plans in testing: this admin sees their plan and why another vehicle or journey can't be added; off, nothing shows ──
  const sendPlans = (state, at) => bank.hub('PUT', '/plans', {
    state, at, url: 'https://tavvi.test/plans/mileage', testers: ['admin-1'],
    plans: [{ key: 'free', name: 'Free', free: true, limits: { journeys_month: 1, vehicles: 0 } }],
  });
  assert.equal((await sendPlans('testing', '2026-12-26T12:00:00.000Z')).s, 200);
  await phone.reload();
  await phone.getByRole('heading', { name: 'Your plan: Free (testing)' }).waitFor();
  await phone.getByText('Journeys this month: 0 of 1').waitFor();
  await checkAxe(phone, 'settings with a plan');
  await phone.getByRole('button', { name: 'Add vehicle' }).click();
  await phone.locator('dialog[open]').getByLabel('Vehicle').fill('Test car');
  await phone.locator('dialog[open]').getByRole('button', { name: 'Add vehicle' }).click();
  await phone.getByText('Your plan (Free) includes 0 vehicles, and you have 0.').waitFor();
  if (process.env.SHOT) await phone.screenshot({ path: process.env.SHOT });
  await phone.keyboard.press('Escape');
  await phone.goto(`${BASE}/#log`);
  await phone.getByText('Miles', { exact: true }).click();
  await phone.getByLabel('Business miles').fill('5');
  await phone.getByRole('button', { name: 'Save journey' }).click();
  await phone.getByText('Saved 5').first().waitFor();
  await phone.getByLabel('Business miles').fill('6');
  await phone.getByRole('button', { name: 'Save journey' }).click();
  await phone.getByText('Your plan (Free) includes 1 journeys a month, and you have 1.').waitFor();
  assert.equal((await sendPlans('off', '2026-12-26T12:01:00.000Z')).s, 200);
  await phone.goto(`${BASE}/#more`);
  await phone.getByRole('button', { name: 'Sync now' }).click();
  await phone.getByRole('heading', { name: /^Your plan/ }).waitFor({ state: 'detached' });
  step('Paid plans: the plan shows and stops at its numbers in testing, and goes when plans are off');

  // ── Tavvi.app only: no password form, except at the recovery address once create-admin has opened it on the server ──
  await page.locator('form').filter({ hasText: 'How people sign in' }).getByLabel('How people sign in').selectOption('tavvi');
  await page.getByRole('button', { name: 'Save tavvi.app' }).click();
  await page.getByText('Saved', { exact: true }).waitFor();
  const other = await device();
  await other.goto(BASE);
  await other.getByRole('link', { name: 'Sign in with Tavvi.app Account' }).waitFor();
  assert.equal(await other.getByLabel('Password').count(), 0, 'no password form');
  await other.goto(`${BASE}/#local`);
  await other.reload();
  await other.getByLabel('Email or username').fill('admin@example.com');
  await other.getByLabel('Password').fill('my-own-secret-99');
  await other.getByRole('button', { name: 'Sign in', exact: true }).click();
  await other.getByText('The recovery address is closed').waitFor();
  execFileSync(process.execPath, [fileURLToPath(new URL('../server/src/create-admin.js', import.meta.url)), 'locked@example.com', 'back-in-again-1']);
  await other.getByLabel('Email or username').fill('locked@example.com');
  await other.getByLabel('Password').fill('back-in-again-1');
  await other.getByRole('button', { name: 'Sign in', exact: true }).click();
  await other.getByRole('navigation', { name: 'Main' }).waitFor();
  step('Tavvi.app only hides the password form, and /#local lets an administrator in once it is opened on the server');

  // ── Accessibility ──
  for (const scheme of ['light', 'dark']) {
    const guest = await device(scheme);
    for (const p of ['/', '/welcome', '/signup', '/help', '/privacy', '/accessibility', '/status', '/no-such-page']) {
      await guest.goto(BASE + p);
      if (p === '/') await guest.getByRole('link', { name: 'Sign in with Tavvi.app Account' }).waitFor();
      await checkAxe(guest, `${p} (${scheme})`);
    }
    await phone.emulateMedia({ colorScheme: scheme });
    for (const screen of ['log', 'trips', 'fuel', 'rates', 'report', 'more', 'support', 'site-settings', 'status', 'users', 'backups', 'connector']) {
      await phone.goto(`${BASE}/#${screen}`);
      await phone.locator('.screen').waitFor();
      await phone.waitForLoadState('networkidle');
      await checkAxe(phone, `#${screen} (${scheme})`);
    }
  }
  assert.deepEqual(problems, [], 'no accessibility problems or browser errors');
  step('accessibility: public pages and main screens pass WCAG 2.2 AA checks, light and dark');
  console.log('\nALL PASSED');
} catch (e) {
  console.error(`\nFAILED: ${problems.length ? `${problems.length} problems:\n  ${problems.join('\n  ')}` : e.stack || e}`);
  process.exitCode = 1;
} finally {
  await bank.close();
  await browser.close();
}
