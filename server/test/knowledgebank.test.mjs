// Tests for the Knowledge Bank hub: the Test button, reading a receipt with Claude through the hub key, and
// the feedback the bank gets when an admin approves or turns down what Claude asked for. A stand-in bank
// listens on KB_PORT; the server is started with KNOWLEDGE_BANK_URL pointing at it.
import http from 'node:http';
import pg from 'pg';

const B = process.env.BASE || 'http://localhost:3000';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
async function call(method, p, body, token, type) {
  const headers = token ? { authorization: 'Bearer ' + token } : {};
  if (body) headers['content-type'] = type || 'application/json';
  const r = await fetch(B + p, { method, headers, body: body ? (type ? body : JSON.stringify(body)) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
}
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

// ── The stand-in bank ──
const seen = [];
let reply = { date: '2026-11-04', amount: '60.71', litres: '40.5', pricePerLitre: '149.9', retailer: 'SHELL CARDIFF ROAD' };
const bank = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const json = (() => { try { return JSON.parse(body); } catch { return null; } })();
    seen.push({ path: req.url, key: req.headers['x-api-key'] || req.headers.authorization, beta: req.headers['anthropic-beta'], body: json });
    res.setHeader('content-type', 'application/json');
    if ((req.headers['x-api-key'] || '').replace(/^Bearer /, '') !== 'kb_mileage_test' && !String(req.headers.authorization || '').endsWith('kb_mileage_test')) {
      res.statusCode = 401; res.end('{}'); return;
    }
    if (req.url === '/api/hub') { res.end(JSON.stringify({ app: { name: 'mileage-tracker' }, providers: [{ id: 'anthropic', name: 'Anthropic', ready: true }], policy: { enabled: true } })); return; }
    if (req.url === '/anthropic/v1/messages') {
      res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: json.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(reply) }], usage: { input_tokens: 10, output_tokens: 10 } }));
      return;
    }
    if (req.url === '/api/remember' || req.url === '/api/feedback') { res.end('{"ok":true}'); return; }
    res.statusCode = 404; res.end('{}');
  });
});
await new Promise((r) => bank.listen(Number(process.env.KB_PORT), '127.0.0.1', r));
const until = async (fn) => { for (let i = 0; i < 50 && !fn(); i++) await new Promise((r) => setTimeout(r, 100)); return fn(); };

const admin = (await call('POST', '/api/auth/login', { username: 'admin', password: 'adminpass123' })).j.token;
await call('POST', '/api/users', { username: 'erin', password: 'erinpass1' }, admin);
const erin = (await call('POST', '/api/auth/login', { username: 'erin', password: 'erinpass1' })).j.token;

// ── Test button ──
ok((await call('POST', '/api/admin/settings/test-knowledge-bank', null, erin)).s === 403, 'only admins test the Knowledge Bank');
let r = await call('GET', '/api/admin/settings', null, admin);
ok(r.j.knowledgeBank.configured === true && r.j.fields.find((f) => f.name === 'KNOWLEDGE_BANK_KEY').secret, 'set from the environment, the hub key is a secret');
r = await call('POST', '/api/admin/settings/test-knowledge-bank', null, admin);
ok(r.s === 200 && r.j.ok && r.j.anthropic === true && r.j.app.name === 'mileage-tracker', 'Test reaches the bank with the hub key and sees Claude is available');
ok(seen.some((x) => x.path === '/api/hub' && x.key === 'kb_mileage_test'), 'the hub key is sent as x-api-key');
ok(!JSON.stringify(r.j).includes('kb_mileage_test'), 'the key never comes back');

// ── Reading a receipt with AI ──
r = await call('GET', '/api/auth/me', null, erin);
ok(r.j.features.receiptAi === true, 'the app is told receipts can be read with AI');
const photo = Buffer.from('ffd8ffe000104a464946', 'hex');
r = await call('POST', '/api/receipts/read-ai', photo, erin, 'image/jpeg');
ok(r.s === 200 && r.j.fields.date === '2026-11-04' && r.j.fields.amount === '60.71' && r.j.fields.litres === '40.50' && r.j.fields.description === 'SHELL CARDIFF ROAD', 'Read it with AI returns the fields');
const sent = seen.find((x) => x.path === '/anthropic/v1/messages');
ok(sent && sent.body.model === 'claude-opus-5-5' && sent.body.messages[0].content[0].type === 'image'
  && sent.body.messages[0].content[0].source.data === photo.toString('base64') && /kb_mileage_test/.test(sent.key), 'the photo goes to Claude through the hub, with the hub key');
reply = { date: '2099-01-01', amount: 'lots', litres: '', pricePerLitre: '', retailer: '' };
r = await call('POST', '/api/receipts/read-ai', photo, erin, 'image/jpeg');
ok(r.s === 200 && r.j.fields.date === '' && r.j.fields.amount === '', 'a future date or a word for the amount is left blank');
ok((await call('POST', '/api/receipts/read-ai', Buffer.from('hi'), erin, 'text/plain')).s === 415, 'only photos and PDFs');
ok((await call('POST', '/api/receipts/read-ai', photo, null, 'image/jpeg')).s === 401, 'signed in only');
await call('PUT', '/api/admin/settings', { values: { FLAG_RECEIPT_AI: 'false' } }, admin);
ok((await call('POST', '/api/receipts/read-ai', photo, erin, 'image/jpeg')).s === 403, 'switched off as a feature, it is refused');
ok((await call('GET', '/api/auth/me', null, erin)).j.features.receiptAi === false, 'and the app is told');
await call('PUT', '/api/admin/settings', { values: { FLAG_RECEIPT_AI: null } }, admin);

// ── Feedback: an admin's yes or no to Claude ──
let { rows: [cr] } = await db.query("INSERT INTO change_requests (kind, params, summary, reason) VALUES ('run_backup', '{}', 'Run a backup now', 'none for a week') RETURNING id");
r = await call('POST', `/api/connector/requests/${cr.id}/reject`, null, admin);
ok(r.s === 200, 'reject a request');
ok(await until(() => seen.some((x) => x.path === '/api/feedback' && x.body.approved === false && /Run a backup now/.test(x.body.content))), 'turning it down tells the bank (approved: false)');
({ rows: [cr] } = await db.query("INSERT INTO suggestions (title, detail) VALUES ('Warn before the disk fills', 'detail') RETURNING id"));
await call('POST', `/api/connector/suggestions/${cr.id}/added`, null, admin);
ok(await until(() => seen.some((x) => x.path === '/api/feedback' && x.body.approved === true && /Warn before the disk fills/.test(x.body.content))), 'keeping a suggestion tells the bank (approved: true)');

// ── The bank going away ──
bank.close();
await new Promise((res) => setTimeout(res, 100));
r = await call('POST', '/api/admin/settings/test-knowledge-bank', null, admin);
ok(r.s === 400 && /Couldn't reach the Knowledge Bank/.test(r.j.error), 'a bank that is down says so');
r = await call('GET', '/api/admin/attention', null, admin);
ok(r.j.items.some((i) => i.title === "The Knowledge Bank isn't answering"), 'and Needs attention shows it');
({ rows: [cr] } = await db.query("INSERT INTO change_requests (kind, params, summary) VALUES ('run_backup', '{}', 'Run a backup') RETURNING id"));
ok((await call('POST', `/api/connector/requests/${cr.id}/reject`, null, admin)).s === 200, 'deciding still works while the bank is down');

await db.end();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exitCode = fails ? 1 : 0;
