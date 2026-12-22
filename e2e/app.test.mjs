// Drives the real app in a browser: sign in, vehicles, journeys, receipt scan, report exports, CSV import, search and Ctrl+S, second device,
// two-step sign-in, password reset by email, backups, the activity log, the Claude connector, the admin screens, site settings,
// maintenance mode and signed-in devices.
// Needs a server on an EMPTY database with ADMIN_PASSWORD, APP_URL, SMTP_HOST=127.0.0.1 and SMTP_PORT set
// and ADMIN_USERNAME unset (run.mjs does this):
//   BASE=http://localhost:3000 ADMIN_PASSWORD=... SMTP_PORT=... node e2e/app.test.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { startSmtpSink } from '../server/test/smtp-sink.mjs';
import { codeAt, currentStep } from '../server/src/totp.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.env.BASE || 'http://localhost:3000';
const FIRST_PW = process.env.ADMIN_PASSWORD;
const PW = 'my-own-secret-99';
const NEW_PW = 'after-the-reset-7';
const FOCUS = 'Ford Focus AB12 CDE';
const VAN = 'Transit van XY70 ZZZ';

const ALTCHA = `customElements.define('altcha-widget', class extends HTMLElement { connectedCallback() {
  setTimeout(() => this.dispatchEvent(new CustomEvent('statechange', { detail: { state: 'verified', payload: 'good' } })), 50); } });`;

const step = (name) => console.log(`PASS ${name}`);
const browser = await chromium.launch();
const mail = await startSmtpSink(Number(process.env.SMTP_PORT));
const problems = [];
const pages = [];

async function newDevice() {
  const context = await browser.newContext({ viewport: { width: 400, height: 850 }, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  pages.push(page);
  // Anything the browser refuses (e.g. under the Content-Security-Policy) or the app throws fails the run.
  // (A refused request is logged by the browser too; wrong passwords and codes, and signing in during
  // maintenance mode (503), are part of the test.)
  page.on('console', (m) => { if (m.type() === 'error' && !/the server responded with a status of (40[01]|503) /.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  // Nothing may be fetched from another origin.
  await context.route((url) => url.origin !== new URL(BASE).origin, (route) => { problems.push(`external request: ${route.request().url()}`); route.abort(); });
  // …except the network's check that you are a person, on "Forgot your password?": a stand-in that passes at once.
  await context.route('https://cdn.tavvi.app/altcha/**', (route) => route.fulfill({ contentType: 'text/javascript', body: ALTCHA }));
  return page;
}

async function signIn(page, password) {
  await page.goto(BASE);
  await page.getByLabel('Email or username').fill('admin@example.com');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
/** Wait until a locator matches exactly n elements. */
async function assertCount(locator, n) {
  const deadline = Date.now() + 15000;
  while ((await locator.count()) !== n) {
    if (Date.now() > deadline) assert.fail(`expected ${n} matches, found ${await locator.count()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const tab = (page, name) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).click();
const synced = async (page) => {
  await tab(page, 'Settings');
  await page.getByText('Everything is synced').waitFor();
};

/** A photo-like image of a till receipt dated today, rendered by the browser. */
async function receiptPhoto(dateText) {
  const page = await browser.newPage({ viewport: { width: 420, height: 640 }, deviceScaleFactor: 3 });
  await page.setContent(`<body style="margin:0;background:#bbb;padding:30px"><div style="background:#fafafa;font:15px/1.5 monospace;padding:24px;transform:rotate(1.5deg)">
    <div style="text-align:center;font-weight:bold;font-size:20px">TESCO EXTRA</div><div style="text-align:center">CARDIFF WESTERN AVE<br>VAT NO 220 4302 31</div><br>
    PUMP 04 UNLEADED<br>42.31 LITRES @ 139.9 P/L<br><br>FUEL TOTAL &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; £59.19<br><b>TOTAL TO PAY &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; £59.19</b><br>VISA DEBIT &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; £59.19<br><br>${dateText} 17:42<br>THANK YOU</div></body>`);
  const buffer = await page.screenshot({ type: 'jpeg', quality: 85 });
  await page.close();
  return buffer;
}

try {
  const page = await newDevice();

  // ── First sign-in: the admin has to choose their own password ──
  await signIn(page, FIRST_PW);
  await page.getByLabel('Password you were given').fill(FIRST_PW);
  await page.getByLabel('New password', { exact: true }).fill(PW);
  await page.getByLabel('New password again').fill(PW);
  await page.getByRole('button', { name: 'Save password' }).click();
  await page.getByRole('navigation', { name: 'Main' }).waitFor();
  step('first sign-in and password change');

  // ── A rate, so journeys have a value ──
  await tab(page, 'Rates');
  await page.getByRole('button', { name: 'Add rate' }).first().click();
  const rateForm = page.locator('dialog[open]');
  await rateForm.getByLabel('Pence per mile').fill('45');
  await rateForm.getByLabel('Starts').fill('2020-01-01');
  await rateForm.getByRole('button', { name: 'Add rate' }).click();
  await rateForm.waitFor({ state: 'hidden' });

  // ── One vehicle: no picker on the journey form ──
  await tab(page, 'Settings');
  const addVehicle = async (name) => {
    await page.getByRole('button', { name: 'Add vehicle' }).click();
    const form = page.locator('dialog[open]');
    await form.getByLabel('Vehicle').fill(name);
    await form.getByRole('button', { name: 'Add vehicle' }).click();
    await form.waitFor({ state: 'hidden' });
  };
  await addVehicle(FOCUS);
  await tab(page, 'Log');
  await page.getByRole('button', { name: 'Save journey' }).waitFor();
  assert.equal(await page.getByLabel('Vehicle').count(), 0, 'no vehicle picker with a single vehicle');
  await page.getByRole('radio', { name: 'Odometer' }).click();
  await page.getByLabel('Start reading').fill('41250');
  await page.getByLabel('End reading').fill('41292.5');
  await page.getByLabel('Where and why').fill('Site visit, Newport');
  await page.getByRole('button', { name: 'Save journey' }).click();
  await page.getByText('Saved 42.5 miles').waitFor();
  step('journey logged with a single vehicle');

  // ── Two vehicles: pick one per journey; odometer follows the vehicle ──
  await tab(page, 'Settings');
  await addVehicle(VAN);
  await page.getByRole('button', { name: 'Add vehicle' }).click();
  await page.locator('dialog[open]').getByLabel('Vehicle').fill(VAN.toLowerCase());
  await page.locator('dialog[open]').getByRole('button', { name: 'Add vehicle' }).click();
  await page.getByText('You already have a vehicle with that name').waitFor();
  await page.locator('dialog[open]').getByRole('button', { name: 'Close' }).click();

  await tab(page, 'Log');
  const picker = page.getByLabel('Vehicle');
  assert.equal(await picker.locator('option:checked').textContent(), FOCUS, 'defaults to the vehicle used last');
  assert.equal(await page.getByLabel('Start reading').inputValue(), '41292.5', "start reading carries on from that vehicle's last journey");
  await picker.selectOption({ label: VAN });
  assert.equal(await page.getByLabel('Start reading').inputValue(), '', 'a vehicle with no journeys has no reading to carry on from');
  await page.getByRole('radio', { name: 'Miles' }).click();
  await page.getByLabel('Business miles').fill('88');
  await page.getByLabel('Where and why').fill('Delivery, Bristol');
  await page.getByRole('button', { name: 'Save journey' }).click();
  await page.getByText('Saved 88.0 miles').waitFor();

  await tab(page, 'Journeys');
  const rows = page.locator('.logbook li');
  await rows.filter({ hasText: 'Delivery, Bristol' }).filter({ hasText: VAN }).waitFor();
  await rows.filter({ hasText: 'Site visit, Newport' }).filter({ hasText: FOCUS }).waitFor();
  step('journeys logged against two vehicles');

  // ── Receipt scan fills in the fuel form ──
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const iso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  // Fuel closes on the 7th and mileage on the 9th, so on the 8th and 9th fuel bought today is on next month's
  // report. Date the receipt the 7th then, so it's on this period's report with today's journeys.
  const fuelDay = [8, 9].includes(now.getDate()) ? 7 : now.getDate();
  const fuelIso = `${iso.slice(0, 8)}${pad(fuelDay)}`;
  const photo = await receiptPhoto(`${pad(fuelDay)}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`);
  await tab(page, 'Fuel');
  await page.getByRole('button', { name: 'Add fuel' }).click();
  const fuelForm = page.locator('dialog[open]').first();
  await fuelForm.locator('input[type=file][accept="image/*"]:not([capture])').setInputFiles({ name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: photo });
  await page.getByRole('heading', { name: 'Review scanned receipt' }).waitFor({ timeout: 90000 });
  assert.equal(await page.getByLabel('Purchase date').inputValue(), fuelIso);
  assert.equal(await page.getByLabel('Amount paid (£)').inputValue(), '59.19');
  assert.equal(await page.getByLabel('Litres').last().inputValue(), '42.31');
  assert.equal(await page.getByLabel('Retailer').inputValue(), 'TESCO EXTRA');
  // The stand-in Knowledge Bank's Claude reads the same receipt; what it reads is marked.
  await page.getByRole('button', { name: 'Read it with AI' }).click();
  await page.getByText('Read by AI').first().waitFor();
  assert.equal(await page.getByLabel('Amount paid (£)').inputValue(), '59.19');
  assert.equal(await page.getByLabel('Purchase date').inputValue(), fuelIso, "a field the AI couldn't read keeps the scanner's");
  assert.equal(await page.getByRole('button', { name: 'Read it with AI' }).count(), 0, 'read once');
  await page.getByRole('button', { name: 'Use these details' }).click();
  await fuelForm.getByLabel('Vehicle').selectOption({ label: VAN });
  await fuelForm.getByRole('button', { name: 'Save fuel' }).click();
  await page.locator('.logbook li').filter({ hasText: 'TESCO EXTRA' }).filter({ hasText: VAN }).waitFor();
  step('receipt scanned on the device, read again with AI through the Knowledge Bank, and saved as fuel');

  // ── Report: totals, vehicle filter, CSV and PDF ──
  await tab(page, 'Report');
  const total = (label) => page.locator('.totals div').filter({ hasText: label }).locator('dd').textContent();
  assert.equal(await total('Business miles'), '130.5');
  assert.equal(await total('To claim'), '£58.73');
  const download = async (button) => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: button }).click()]);
    return { name: d.suggestedFilename(), data: fs.readFileSync(await d.path()) };
  };
  let csv = await download('Journeys (CSV)');
  const journeysExport = csv.data;
  assert.match(csv.name, /^mileage-journeys_Administrator_\d{4}-\d\d-\d\d_to_\d{4}-\d\d-\d\d\.csv$/);
  assert.deepEqual(csv.data.toString().replace(/^﻿/, '').trim().split('\r\n'), [
    'Date,Vehicle,Journey,Start odometer,End odometer,Miles,Pence per mile,Rate type,Amount (GBP)',
    `${iso},${VAN},"Delivery, Bristol",,,88.0,45,Rate period,39.60`,
    `${iso},${FOCUS},"Site visit, Newport",41250,41292.5,42.5,45,Rate period,19.13`,
  ]);
  csv = await download('Fuel (CSV)');
  assert.equal(csv.data.toString().trim().split('\r\n')[1], `${fuelIso},${VAN},TESCO EXTRA,42.31,139.9,,1,59.19`);

  await page.getByLabel('Vehicle').selectOption({ label: FOCUS });
  assert.equal(await total('Business miles'), '42.5');
  assert.equal(await total('Journeys'), '1');
  assert.equal(await page.getByRole('button', { name: 'Fuel (CSV)' }).isDisabled(), true, 'no fuel for that vehicle');
  csv = await download('Journeys (CSV)');
  assert.equal(csv.data.toString().trim().split('\r\n').length, 2, 'filtered export has the one journey');
  await page.getByLabel('Vehicle').selectOption({ label: 'All vehicles' });
  const pdf = await download('Download PDF');
  assert.match(pdf.name, /^mileage-claim_Administrator_.*\.pdf$/);
  assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
  step('report totals, vehicle filter, CSV and PDF downloads');

  // ── Import journeys from a spreadsheet ──
  await tab(page, 'Journeys');
  await page.getByRole('button', { name: 'Import' }).click();
  const importer = page.locator('dialog[open]');
  const chooseFile = (name, text) => importer.getByTestId('import-picker').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
  await chooseFile('export.csv', journeysExport);
  await importer.getByText('No new journeys to import.').waitFor();
  await importer.getByText('2 already in your journeys').waitFor();
  await chooseFile('old-logbook.csv', [
    'Date,Purpose,Start,End,Distance,Car',
    `03/02/2025,"Depot run, Swansea",,,61.5,${VAN}`,
    `04/02/2025,Client visit Bath,52000,52047.2,,${FOCUS}`,
    '31/02/2025,Impossible date,,,5,',
  ].join('\r\n'));
  await importer.getByText('2 journeys to import, 3 Feb 2025 to 4 Feb 2025, 108.7 miles in total.').waitFor();
  await importer.getByText("Row 4: \"31/02/2025\" isn't a date").waitFor();
  await importer.getByRole('button', { name: 'Import 2 journeys' }).click();
  await page.getByText('Imported 2 journeys').waitFor();
  await rows.filter({ hasText: 'Depot run, Swansea' }).filter({ hasText: VAN }).filter({ hasText: '61.5' }).waitFor();
  await rows.filter({ hasText: 'Client visit Bath' }).filter({ hasText: '52000 to 52047.2' }).filter({ hasText: '47.2' }).waitFor();
  step('journeys imported from a CSV file, without duplicating existing ones');

  // ── Search the lists, and save with Ctrl+S ──
  const search = page.getByRole('searchbox', { name: 'Search journeys' });
  await page.getByRole('heading', { name: 'Journeys' }).click(); // not in a text box
  await page.keyboard.press('/');
  assert.equal(await search.evaluate((el) => el === document.activeElement), true, '/ goes to the search box');
  await page.keyboard.type('swansea van');
  await assertCount(rows, 1);
  await page.getByText('1 journey, 61.5 mi').waitFor();
  await search.fill('february 2025');
  await assertCount(rows, 2);
  await search.press('Escape');
  assert.equal(await search.inputValue(), '', 'Esc clears the search');
  await assertCount(rows, 4);
  await search.fill('nowhere at all');
  await page.getByText('No journeys match').waitFor();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await assertCount(rows, 4);
  await page.getByRole('heading', { name: 'Journeys' }).click();
  await page.keyboard.press('Control+k');
  assert.equal(await search.evaluate((el) => el === document.activeElement), true, 'Ctrl+K goes to the search box');

  await rows.filter({ hasText: 'Client visit Bath' }).getByRole('button').click();
  await page.locator('dialog[open]').getByLabel('Where and why').fill('Client visit Bath and Wells');
  await page.keyboard.press('Control+s');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await rows.filter({ hasText: 'Client visit Bath and Wells' }).filter({ hasText: '47.2' }).waitFor();

  await tab(page, 'Fuel');
  await page.getByRole('searchbox', { name: 'Search fuel' }).fill('tesco 59.19');
  await assertCount(page.locator('.logbook li'), 1);
  await page.getByRole('searchbox', { name: 'Search fuel' }).fill('shell');
  await page.getByText('No fuel matches').waitFor();

  await tab(page, 'Settings');
  await page.getByRole('heading', { name: 'Settings' }).first().click();
  await page.keyboard.press('Control+s');
  await page.getByText('Click in the part you want to save, then press Ctrl+S').waitFor();
  await tab(page, 'Log');
  await page.getByRole('radio', { name: 'Miles' }).click();
  await page.getByLabel('Business miles').fill('3');
  await page.getByLabel('Where and why').fill('Post office');
  await page.keyboard.press('Control+s');
  await page.getByText('Saved 3.0 miles').waitFor();
  step('lists searched, and changes saved with Ctrl+S');

  // ── Everything reaches a second device ──
  await synced(page);
  const phone = await newDevice();
  await signIn(phone, PW);
  await tab(phone, 'Journeys');
  await phone.locator('.logbook li').filter({ hasText: 'Delivery, Bristol' }).filter({ hasText: VAN }).waitFor();
  await phone.locator('.logbook li').filter({ hasText: 'Depot run, Swansea' }).waitFor();
  await tab(phone, 'Fuel');
  await phone.locator('.logbook li').filter({ hasText: 'TESCO EXTRA' }).filter({ hasText: VAN }).waitFor();
  await tab(phone, 'Settings');
  await phone.getByRole('navigation', { name: 'Your vehicles' }).getByRole('button', { name: FOCUS }).waitFor();

  // Remove a vehicle on the second device: the first stops offering it, but its journeys keep the name.
  await phone.getByRole('navigation', { name: 'Your vehicles' }).getByRole('button', { name: VAN }).click();
  phone.once('dialog', (d) => d.accept());
  await phone.locator('dialog[open]').getByRole('button', { name: 'Remove' }).click();
  await synced(phone);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByRole('navigation', { name: 'Your vehicles' }).getByRole('button', { name: VAN }).waitFor({ state: 'detached' });
  await tab(page, 'Log');
  await page.getByRole('button', { name: 'Save journey' }).waitFor();
  assert.equal(await page.getByLabel('Vehicle').count(), 0, 'picker goes away once one vehicle is left');
  await tab(page, 'Journeys');
  await page.locator('.logbook li').filter({ hasText: 'Delivery, Bristol' }).filter({ hasText: VAN }).waitFor();
  step('second device syncs vehicles, journeys and fuel');

  // ── Two-step sign-in ──
  await tab(page, 'Settings');
  await page.getByRole('button', { name: 'Set up two-step sign-in' }).click();
  const setup = page.locator('dialog[open]');
  await setup.getByRole('img', { name: 'QR code for your authenticator app' }).waitFor();
  const secret = (await setup.getByTestId('totp-secret').textContent()).replace(/\s/g, '');
  await setup.getByLabel('Code from the app').fill('000000');
  await setup.getByRole('button', { name: 'Turn on' }).click();
  await setup.getByText("That code isn't right").waitFor();
  const usedStep = currentStep();
  await setup.getByLabel('Code from the app').fill(codeAt(secret, usedStep));
  await setup.getByRole('button', { name: 'Turn on' }).click();
  await setup.locator('.codes li').first().waitFor();
  const recovery = await setup.locator('.codes li').allTextContents();
  assert.equal(recovery.length, 10);
  await setup.getByRole('button', { name: "I've saved them" }).click();
  await page.getByText('On. Signing in needs your password and a code').waitFor();

  const laptop = await newDevice();
  await signIn(laptop, PW);
  const codeBox = laptop.getByLabel('Code from your authenticator app');
  await codeBox.fill('123456');
  await laptop.getByRole('button', { name: 'Sign in' }).click();
  await laptop.getByText("That code isn't right").waitFor();
  await codeBox.fill(codeAt(secret, usedStep + 1));
  await laptop.getByRole('button', { name: 'Sign in' }).click();
  await laptop.getByRole('navigation', { name: 'Main' }).waitFor();
  step('two-step sign-in set up and used on another device');

  // ── Forgotten password: reset link by email, then sign in with a recovery code ──
  const tablet = await newDevice();
  await tablet.goto(BASE);
  await tablet.getByRole('button', { name: 'Forgot your password?' }).click();
  await tablet.getByLabel('Email address').fill('admin@example.com');
  await tablet.getByRole('button', { name: 'Send reset link' }).click();
  await tablet.getByText('a link to choose a new password is on its way').waitFor();
  const email = await mail.next();
  assert.equal(email.to, 'admin@example.com');
  const link = /http:\/\/\S+#reset\?token=[\w-]+/.exec(email.text)[0];
  await tablet.goto(link);
  await tablet.getByLabel('New password', { exact: true }).fill(NEW_PW);
  await tablet.getByLabel('New password again').fill(NEW_PW);
  await tablet.getByRole('button', { name: 'Save password' }).click();
  await tablet.getByText('Your password has been changed').waitFor();
  await tablet.getByRole('button', { name: 'Sign in' }).click();
  await tablet.getByLabel('Email or username').fill('admin@example.com');
  await tablet.getByLabel('Password').fill(NEW_PW);
  await tablet.getByRole('button', { name: 'Sign in' }).click();
  await tablet.getByLabel('Code from your authenticator app').fill(recovery[0]);
  await tablet.getByRole('button', { name: 'Sign in' }).click();
  await tablet.getByRole('navigation', { name: 'Main' }).waitFor();
  // The reset signed the other devices out.
  // On Settings an admin's device asks the server what needs attention, which notices straight away.
  await tab(laptop, 'Settings');
  await laptop.getByText('Your session ended').waitFor();
  step('password reset by email, then sign-in with a recovery code');

  // ── Backups: keep only so many ──
  await tab(tablet, 'Settings');
  await tablet.getByRole('button', { name: 'Backups Back up and restore' }).click();
  const downloads = tablet.locator('.backups').getByRole('button', { name: 'Download' });
  for (const n of [1, 2, 3]) {
    await tablet.getByRole('button', { name: 'Back up now' }).click();
    await assertCount(downloads, n);
  }
  assert.equal(await tablet.getByLabel('Backups to keep').inputValue(), '30');
  await tablet.getByLabel('Backups to keep').fill('0');
  await tablet.getByText('Enter a whole number from 1 to 365').waitFor();
  await tablet.getByLabel('Backups to keep').fill('2');
  tablet.once('dialog', (d) => { assert.match(d.message(), /Keep only the newest 2\?/); d.accept(); });
  await tablet.getByRole('button', { name: 'Save' }).click();
  await tablet.getByText('Saved. 1 older backup deleted.').waitFor();
  await assertCount(downloads, 2);
  await tablet.getByRole('button', { name: 'Back up now' }).click();
  await tablet.getByText('Backup complete').last().waitFor();
  await assertCount(downloads, 2);
  tablet.once('dialog', (d) => { assert.match(d.message(), /The file is deleted too/); d.accept(); });
  await tablet.locator('.backups li').first().getByRole('button', { name: 'Delete' }).click();
  await tablet.getByText('Backup deleted').waitFor();
  await assertCount(downloads, 1);
  step('backups beyond the number to keep are deleted, and one can be deleted by hand');

  // ── Activity log ──
  await tab(tablet, 'Settings');
  await tablet.getByRole('button', { name: 'Activity log' }).click();
  const log = tablet.locator('.activity li');
  await log.filter({ hasText: 'admin@example.com signed in with a recovery code' }).waitFor();
  await log.filter({ hasText: 'admin@example.com set a new password from a reset email' }).waitFor();
  await log.filter({ hasText: 'admin@example.com turned on two-step sign-in' }).waitFor();
  await log.filter({ hasText: 'Set backups to keep to 2 (was 30), deleting 1 older backup' }).waitFor();
  step('activity log shows the security and backup changes');

  // ── Claude connector: sign in on a web page, read errors, ask for a change, admin approves ──
  await tablet.locator('.back').click();
  await tablet.getByRole('button', { name: 'Claude connector' }).click();
  const mcpUrl = (await tablet.getByTestId('connector-url').textContent()).trim();
  assert.equal(mcpUrl, `${BASE}/mcp`);
  await tablet.getByLabel('Let Claude suggest and request changes').click();
  await tablet.locator('input[type=checkbox]:checked').waitFor();
  await tablet.getByText("Claude isn't connected.").waitFor();

  // What Claude does when the connector is added: register, then send the admin to the sign-in page.
  const post = async (path, body, token) => {
    const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return r.json();
  };
  // Any address works; a real file, since an address the app doesn't have is a 404 and the browser logs that as an error.
  const redirectUri = `${BASE}/icon.svg`;
  const client = await post('/oauth/register', { client_name: 'Claude (browser test)', redirect_uris: [redirectUri] });
  const verifier = crypto.randomBytes(32).toString('base64url');
  const consent = await newDevice();
  await consent.goto(`${BASE}/oauth/authorize?` + new URLSearchParams({
    response_type: 'code', client_id: client.client_id, redirect_uri: redirectUri, state: 'abc',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }));
  await consent.getByText('Claude (browser test)').waitFor();
  await consent.getByLabel('Email or username').fill('admin@example.com');
  await consent.getByLabel('Password').fill('not-the-password');
  await consent.getByRole('button', { name: 'Sign in and connect' }).click();
  await consent.getByText('Wrong username or password').waitFor();
  await consent.getByLabel('Password').fill(NEW_PW);
  await consent.getByRole('button', { name: 'Sign in and connect' }).click();
  await consent.getByLabel('Code from your authenticator app').fill(recovery[1]);
  await consent.getByLabel('Password').fill(NEW_PW);
  await consent.getByRole('button', { name: 'Sign in and connect' }).click();
  await consent.waitForURL((u) => u.href.startsWith(redirectUri) && u.searchParams.has('code'));
  const returned = new URL(consent.url());
  assert.equal(returned.searchParams.get('state'), 'abc');
  const tokens = await (await fetch(`${BASE}/oauth/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: returned.searchParams.get('code'), code_verifier: verifier, client_id: client.client_id, redirect_uri: redirectUri }),
  })).json();
  let rpcId = 0;
  const claude = async (name, args = {}) => {
    const r = await post('/mcp', { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }, tokens.access_token);
    assert.equal(r.result.isError, undefined, r.result.content[0].text);
    return JSON.parse(r.result.content[0].text);
  };
  assert.equal((await claude('app_status')).unresolvedErrors, 0);

  // A crash in the app on someone's device shows up for Claude.
  const crashing = await tablet.context().newPage();
  await crashing.goto(BASE);
  await crashing.getByRole('navigation', { name: 'Main' }).waitFor();
  await crashing.evaluate(() => { setTimeout(() => { throw new Error('Browser test crash'); }, 0); });
  let errors = [];
  for (let i = 0; i < 50 && !errors.length; i++) {
    await new Promise((r) => setTimeout(r, 200));
    errors = (await claude('recent_errors')).errors;
  }
  await crashing.close();
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /Browser test crash/);
  assert.equal(errors[0].source, 'app');
  assert.equal((await claude('error_details', { id: errors[0].id })).context.user, 'admin@example.com');

  await claude('suggest_improvement', { title: 'Show errors to admins in the app', detail: 'Admins can only see errors through the connector.' });
  const asked = await claude('request_backup', { reason: 'Before looking into the crash' });
  assert.equal(asked.request.status, 'pending');

  // The admin sees the connection, the suggestion and the request, and approves it.
  await tablet.locator('.back').click();
  await tablet.getByRole('button', { name: 'Claude connector' }).click();
  await tablet.getByText('Connected by admin@example.com on').waitFor();
  await tablet.getByText('Show errors to admins in the app').waitFor();
  const waiting = tablet.locator('.activity li').filter({ hasText: 'Run a backup now' });
  await waiting.getByText('Why: Before looking into the crash').waitFor();
  await waiting.getByRole('button', { name: 'Approve' }).click();
  await tablet.getByText('Done. Backup made').waitFor();
  await tablet.getByText('Nothing is waiting for approval.').waitFor();
  assert.equal((await claude('list_change_requests')).requests[0].status, 'applied');

  // Disconnecting cuts Claude off.
  tablet.once('dialog', (d) => d.accept());
  await tablet.getByRole('button', { name: 'Disconnect' }).click();
  await tablet.getByText("Claude isn't connected.").waitFor();
  const cut = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.access_token}` }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
  assert.equal(cut.status, 401);
  step('Claude connector: web sign-in, errors, an approved change, disconnect');

  // ── Administration: status, error log, scheduled jobs, release checklist, what's new ──
  await tablet.locator('.back').click();
  const statusLink = tablet.getByRole('button', { name: /^Status/ });
  await statusLink.getByText(/needs? attention$/).waitFor();
  await statusLink.click();
  const attention = tablet.locator('.attention');
  await attention.getByText('1 unresolved error').waitFor();
  await attention.getByText(/to try in version \d/).waitFor();
  await attention.getByText('1 unresolved error').click();
  await tablet.getByRole('heading', { name: 'Error log' }).waitFor();
  const crashEntry = tablet.locator('.errors li').filter({ hasText: 'Browser test crash' });
  await crashEntry.getByText('In the app').waitFor();
  await crashEntry.getByText('Details').click();
  await crashEntry.getByText('admin@example.com').waitFor();
  await crashEntry.getByRole('button', { name: 'Resolve' }).click();
  await tablet.getByText('No open errors').waitFor();
  await tablet.getByRole('radio', { name: 'Resolved (1)' }).click();
  await crashEntry.waitFor();

  await tablet.locator('.back').click();
  await tablet.getByRole('button', { name: /^Scheduled jobs/ }).click();
  const tidy = tablet.locator('.job').filter({ hasText: 'Tidy receipt photos' });
  await tidy.getByText('when the server started').waitFor();
  await tidy.getByRole('button', { name: 'Run now' }).click();
  await tidy.getByText('by admin@example.com').waitFor();

  await tablet.locator('.back').click();
  await tablet.getByRole('button', { name: /^Release checklist/ }).click();
  const firstCheck = tablet.locator('.check-line').first();
  await firstCheck.getByLabel('Note').fill('Works on the tablet');
  await firstCheck.getByRole('button', { name: 'Pass' }).click();
  await firstCheck.getByText(/^Passed by admin@example\.com/).waitFor();
  assert.equal(await firstCheck.getByRole('button', { name: 'Pass' }).getAttribute('aria-pressed'), 'true');

  await tablet.locator('.back').click();
  await tablet.getByRole('link', { name: "What's new", exact: true }).click();
  await tablet.getByRole('heading', { name: /^Version \d+\.\d+\.\d+ This version$/ }).waitFor();
  assert.equal(await tablet.getByRole('heading', { name: 'Try it' }).count(), 0, 'the checklist lines are not news');
  step('admin screens: status, error log, scheduled jobs, release checklist, what\'s new');

  // ── Site settings: a test email, a setting saved with Ctrl+S, maintenance mode ──
  await tablet.locator('.back').click();
  await tablet.getByRole('button', { name: /^Site settings/ }).click();
  const emailForm = tablet.locator('form').filter({ has: tablet.getByRole('heading', { name: 'Email', exact: true }) });
  await emailForm.getByText("From the server's environment").first().waitFor();
  const testMail = mail.next();
  await emailForm.getByLabel('Send a test email to').fill('boss@example.com');
  await emailForm.getByRole('button', { name: 'Send test email' }).click();
  assert.match((await testMail).text, /Email works/);
  await tablet.getByText('Sent to boss@example.com').waitFor();
  await emailForm.getByLabel('From', { exact: true }).fill('Mileage <mileage@example.com>');
  await tablet.keyboard.press('Control+s');
  await emailForm.getByText('Saved here').waitFor();

  const adminToken = await tablet.evaluate(() => localStorage.getItem('mt.token'));
  const created = await fetch(`${BASE}/api/users`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ username: 'driver@example.com', password: 'given-pass-1' }),
  });
  assert.ok(created.ok, `creating a user: ${created.status}`);
  const maintenanceForm = tablet.locator('form').filter({ has: tablet.getByRole('heading', { name: /^Maintenance mode/ }) });
  await maintenanceForm.getByLabel('Maintenance mode on').check();
  await maintenanceForm.getByLabel('Message').fill('Back at six.');
  tablet.once('dialog', (d) => d.accept());
  await maintenanceForm.getByRole('button', { name: 'Save maintenance mode' }).click();
  await tablet.getByText('Maintenance mode is on: only admins can use the server').waitFor();
  const driver = await newDevice();
  await driver.goto(BASE);
  await driver.getByText('Back at six. Administrators can still sign in.').waitFor();
  await driver.getByLabel('Email or username').fill('driver@example.com');
  await driver.getByLabel('Password').fill('given-pass-1');
  await driver.getByRole('button', { name: 'Sign in' }).click();
  await driver.getByRole('alert').filter({ hasText: 'Back at six.' }).waitFor();
  await maintenanceForm.getByLabel('Maintenance mode on').uncheck();
  await maintenanceForm.getByRole('button', { name: 'Save maintenance mode' }).click();
  await tablet.getByText('Maintenance mode is on: only admins can use the server').waitFor({ state: 'detached' });
  step('site settings: test email, a setting saved, maintenance mode on and off');

  // ── Signed-in devices: sign out the others ──
  await driver.getByRole('button', { name: 'Sign in' }).click();
  await driver.getByLabel('Password you were given').fill('given-pass-1');
  await driver.getByLabel('New password', { exact: true }).fill('driver-own-pass');
  await driver.getByLabel('New password again').fill('driver-own-pass');
  await driver.getByRole('button', { name: 'Save password' }).click();
  await driver.getByRole('navigation', { name: 'Main' }).waitFor();
  const driver2 = await newDevice();
  await driver2.goto(BASE);
  await driver2.getByLabel('Email or username').fill('driver@example.com');
  await driver2.getByLabel('Password').fill('driver-own-pass');
  await driver2.getByRole('button', { name: 'Sign in' }).click();
  await driver2.getByRole('navigation', { name: 'Main' }).waitFor();
  await tab(driver, 'Settings');
  const devices = driver.locator('section').filter({ has: driver.getByRole('heading', { name: 'Signed-in devices' }) });
  await devices.getByText('This device').waitFor();
  await assertCount(devices.locator('li'), 2);
  driver.once('dialog', (d) => d.accept());
  await devices.getByRole('button', { name: 'Sign out all other devices' }).click();
  await devices.getByText("You're not signed in anywhere else.").waitFor();
  await tab(driver2, 'Settings');
  await driver2.getByText('Your session ended').waitFor();
  await tab(driver, 'Journeys');
  await tab(driver, 'Settings');
  await devices.getByText('This device').waitFor(); // still signed in here
  step('signed-in devices listed, and the others signed out');

  // ── Feature flags: switch Import off and on ──
  await tab(tablet, 'Settings');
  await tablet.getByRole('button', { name: /^Feature flags/ }).click();
  const importFlag = tablet.getByRole('checkbox', { name: /Import journeys/ });
  tablet.once('dialog', (d) => d.accept());
  await importFlag.click();
  await tablet.getByText('Import journeys is off').waitFor();
  await tab(tablet, 'Journeys');
  await tablet.getByRole('button', { name: 'Add journey' }).waitFor();
  assert.equal(await tablet.getByRole('button', { name: 'Import' }).count(), 0, 'no Import button while it is switched off');
  await tab(tablet, 'Settings');
  await tablet.getByRole('button', { name: /^Feature flags/ }).click();
  await importFlag.click();
  await tablet.getByText('Import journeys is on').waitFor();
  await tab(tablet, 'Journeys');
  await tablet.getByRole('button', { name: 'Import' }).waitFor();
  step('a feature switched off and on again');

  // ── Invite by email ──
  await tab(tablet, 'Settings');
  await tablet.getByRole('button', { name: 'Users Add people' }).click();
  await tablet.getByRole('button', { name: 'Invite by email' }).click();
  const inviteSheet = tablet.locator('dialog[open]');
  await inviteSheet.getByLabel('Their email address').fill('newcomer@example.com');
  await inviteSheet.getByLabel('Name').fill('Newcomer');
  const inviteEmail = mail.next();
  await inviteSheet.getByRole('button', { name: 'Send invite' }).click();
  await tablet.getByText('Invite sent to newcomer@example.com').waitFor();
  await tablet.locator('.rate-row').filter({ hasText: 'Newcomer' }).getByText('Invited').waitFor();
  const inviteUrl = /(http\S+#invite\?token=[\w-]+)/.exec((await inviteEmail).text)[1];
  const newcomer = await newDevice();
  await newcomer.goto(inviteUrl);
  await newcomer.getByRole('heading', { name: 'Welcome to Mileage Tracker' }).waitFor();
  await newcomer.getByLabel('New password', { exact: true }).fill('newcomer-pass-1');
  await newcomer.getByLabel('New password again').fill('newcomer-pass-1');
  await newcomer.getByRole('button', { name: 'Save password' }).click();
  await newcomer.getByText('Your account is ready. Sign in as newcomer@example.com').waitFor();
  await newcomer.getByRole('button', { name: 'Sign in' }).click();
  await newcomer.getByLabel('Email or username').fill('newcomer@example.com');
  await newcomer.getByLabel('Password').fill('newcomer-pass-1');
  await newcomer.getByRole('button', { name: 'Sign in' }).click();
  await newcomer.getByRole('navigation', { name: 'Main' }).waitFor();
  step('someone invited by email chooses a password and signs in');

  // ── Alerts: a crash on a device rings the bell ──
  // On a page of its own, so the deliberate crash isn't counted as a problem with the app.
  const crashPage = await newcomer.context().newPage();
  await crashPage.goto(BASE);
  await crashPage.getByRole('navigation', { name: 'Main' }).waitFor();
  await crashPage.evaluate(() => { setTimeout(() => { throw new Error('Bell test crash'); }, 0); });
  await tablet.locator('.back').click();
  for (let i = 0; i < 30 && !(await tablet.locator('.bell .count-badge').count()); i++) {
    await tab(tablet, 'Journeys');
    await tab(tablet, 'Settings');
  }
  await tablet.locator('.bell .count-badge').waitFor();
  await tablet.locator('.bell').click();
  await tablet.locator('.attention li').filter({ hasText: 'New error in the app on a device' }).filter({ hasText: 'Bell test crash' }).waitFor();
  await tablet.locator('.back').click();
  await tablet.getByRole('heading', { name: 'Settings' }).waitFor();
  assert.equal(await tablet.locator('.bell .count-badge').count(), 0, 'opening the alerts marks them read');
  await crashPage.close();
  step('an error rings the bell, and opening it clears the count');

  // ── The update-available bar: on every screen for admins while 9.9.9 waits ──
  const bar = tablet.locator('.updatebar');
  await bar.getByText('Update available: 9.9.9').waitFor();
  await tablet.locator('.tabbar .update-dot').waitFor();
  await tablet.locator('.tabbar').getByRole('link', { name: /Journeys/ }).click();
  await bar.getByText('Update available: 9.9.9').waitFor();
  assert.equal(await bar.getByRole('link', { name: "See what's new" }).getAttribute('href'), 'https://github.com/LifespanSoftware/mileage-tracker/blob/main/CHANGELOG.md');
  const installAsked = new Promise((resolve) => tablet.once('dialog', (d) => { resolve(d.message()); d.dismiss(); }));
  await bar.getByRole('link', { name: 'Update now' }).click();
  assert.match(await installAsked, /^Update to version 9\.9\.9\?/, 'Update now on the bar asks to install on Status');
  await tablet.waitForFunction(() => location.hash === '#status');
  step('the update bar shows on every screen with a dot on Settings, and its Update now asks on Status');
  await bar.getByRole('button', { name: 'Hide until the version after 9.9.9' }).click();
  await bar.waitFor({ state: 'detached' });
  await tablet.reload();
  await tablet.getByRole('heading', { name: 'Status' }).waitFor();
  await tablet.waitForTimeout(500);
  assert.equal(await tablet.locator('.updatebar, .tabbar .update-dot').count(), 0, 'hidden for 9.9.9, also after a reload');
  step('the update bar hides for that version');
  await tablet.locator('.back').click();

  // ── Updates (with the stand-in updater folder) ──
  await tablet.getByRole('button', { name: /^Status/ }).click();
  const updates = tablet.locator('section').filter({ has: tablet.getByRole('heading', { name: 'Updates' }) });
  await updates.getByText('9.9.9').first().waitFor();
  const safe = updates.locator('.safe-moment');
  await safe.getByText('Automatic updates install between 03:30 and 05:30', { exact: false }).waitFor();
  await safe.getByText('Waiting to install 9.9.9').waitFor();
  await safe.getByText('Database backup is running.').waitFor();
  await safe.locator('.safe-checks li.is-ok').filter({ hasText: "GitHub's checks passed on 9.9.9" }).waitFor();
  await safe.locator('.safe-checks li.is-wait').filter({ hasText: /^Someone changed something/ }).waitFor();
  step('automatic updates show their window and what they are waiting for');
  await updates.getByRole('button', { name: 'Change' }).click();
  await updates.getByLabel('Quiet time from').fill('02:15');
  await updates.getByLabel('to', { exact: true }).fill('04:45');
  await updates.getByRole('button', { name: 'Save' }).click();
  await safe.getByText('Automatic updates install between 02:15 and 04:45', { exact: false }).waitFor();
  assert.match(fs.readFileSync(`${process.env.UPDATE_DIR}/config.env`, 'utf8'), /UPDATE_TIME=02:15\nUPDATE_UNTIL=04:45/);
  step('the update times are changed in the Updates panel');
  tablet.once('dialog', (d) => d.accept());
  await updates.getByRole('button', { name: 'Update to 9.9.9' }).click();
  await updates.getByText('Waiting for the updater on the container to start').waitFor();
  assert.match(fs.readFileSync(`${process.env.UPDATE_DIR}/request`, 'utf8'), /action=install\nby=admin@example\.com/);
  step('Update now hands the update to the updater');

  // The stand-in updater picks it up and works through the steps; the page follows them, then says how it went.
  const UD = process.env.UPDATE_DIR;
  const st = JSON.parse(fs.readFileSync(`${UD}/status.json`, 'utf8'));
  fs.unlinkSync(`${UD}/request`);
  const steps = ['Getting the new version from GitHub', 'Backing up the database', 'Building the new version', 'Restarting', 'Checking it started'];
  const startedAt = new Date().toISOString();
  fs.writeFileSync(`${UD}/status.json`, JSON.stringify({ ...st, state: 'installing', updatedAt: startedAt, lastUpdate: { at: startedAt, ok: false, message: '' },
    progress: { kind: 'update', target: '9.9.9', steps, step: 2, startedAt } }));
  await updates.locator('.update-steps li.is-now').filter({ hasText: 'Building the new version' }).waitFor();
  assert.equal(await updates.locator('.update-steps li.is-done').count(), 3, 'the steps done so far are ticked');
  fs.writeFileSync(`${UD}/status.json`, JSON.stringify({ ...st, state: 'idle', updatedAt: new Date().toISOString(), available: false,
    lastUpdate: { at: startedAt, ok: false, from: '1.0.0', to: '9.9.9', message: "Version 9.9.9 didn't start in three minutes. Went back to 1.0.0", by: 'admin@example.com' } }));
  await updates.locator('.update-result.is-fail').getByText("The update didn't work").waitFor();
  await updates.locator('.update-result').getByText("Version 9.9.9 didn't start").waitFor();
  await updates.locator('.update-result').getByRole('button', { name: 'Close' }).click();
  step('the update shows its steps as they happen, then clearly how it went');

  tablet.once('dialog', (d) => d.accept());
  await updates.locator('.kept-versions li').filter({ hasText: '0.9.0' }).getByRole('button', { name: 'Go back to this version' }).click();
  await updates.locator('.update-progress').waitFor();
  assert.match(fs.readFileSync(`${UD}/request`, 'utf8'), /action=goback\ntag=keep-v0\.9\.0\nby=admin@example\.com/);
  assert.equal(await updates.locator('.kept-versions li').filter({ hasText: '1.0.0' }).getByText('Running').count(), 1);
  step('Go back to this version hands it to the updater');

  // The stand-in updater goes back and holds automatic updates; the panel says so until they are resumed.
  fs.unlinkSync(`${UD}/request`);
  const backAt = new Date().toISOString();
  fs.writeFileSync(`${UD}/status.json`, JSON.stringify({ ...st, state: 'idle', updatedAt: backAt,
    versions: st.versions.map((v) => ({ ...v, current: v.tag === 'keep-v0.9.0' })),
    lastUpdate: { at: backAt, ok: true, from: '1.0.0', to: '0.9.0', message: 'Now running 0.9.0. Automatic updates are held until you resume them.', by: 'admin@example.com' },
    held: true, hold: { at: backAt, by: 'admin@example.com', from: '1.0.0', to: '0.9.0' } }));
  await updates.locator('.update-result').getByText(/^Now running version/).waitFor();
  await updates.locator('.update-result').getByRole('button', { name: 'Close' }).click();
  await updates.locator('.update-hold').getByText(/Automatic updates are held: admin@example\.com went back from 1\.0\.0 to 0\.9\.0/).waitFor();
  await updates.getByRole('button', { name: 'Resume automatic updates' }).click();
  await tablet.getByText('Automatic updates are on again.').waitFor();
  assert.match(fs.readFileSync(`${UD}/request`, 'utf8'), /action=resume\nby=admin@example\.com/);
  assert.equal(await updates.locator('.update-hold').count(), 0, 'the hold notice goes');
  step('going back holds automatic updates until Resume automatic updates is pressed');

  assert.deepEqual(problems, [], 'no browser errors, blocked requests or requests to other origins');
  console.log('\nALL PASSED');
} catch (e) {
  console.error(`\nFAILED: ${e.stack || e}`);
  if (problems.length) console.error('Browser problems:\n  ' + problems.join('\n  '));
  // Kept as a CI artifact, to see what the app looked like when it went wrong.
  for (const [i, p] of pages.entries()) await p.screenshot({ path: new URL(`failure-${i + 1}.png`, import.meta.url).pathname, fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await mail.close();
  await browser.close();
}
