// History and the hotel's own Google Sheet, end to end. Starts its own copy of the server
// (port 4702) wired to a fake Google, so no real Google account is touched. Needs the same
// database settings as the app:
//   DATABASE_URL=... JWT_SECRET=... OWNER_PASSWORD=... npm run test:history
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { pool } from '../src/db/pool.js';

const ok = (msg) => console.log(`  ok  ${msg}`);
const PORT = 4702;
const API = `http://localhost:${PORT}`;
const waitFor = async (check, ms = 10000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 150));
  }
  return true;
};

// ---- fake Google: sign-in, several sheets, and the "can everyone open it" check ----
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const account = { client_email: 'history-test@fictional-project.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
const sheets = new Map();
const google = { public: new Set(), noAccess: new Set(), failing: false, rawOnly: true };
const fake = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (req.url === '/token') return send(200, { access_token: 'fake', expires_in: 3600 });
  const exported = /^\/spreadsheets\/d\/([\w-]+)\/export/.exec(req.url);
  if (exported) return google.public.has(exported[1]) ? send(200, {}) : send(401, {});
  if (google.failing) return send(503, { error: { message: 'The service is currently unavailable.' } });
  const [, id] = /^\/v4\/spreadsheets\/([\w-]+)\/values\/A1/.exec(req.url) ?? [];
  if (!id) return send(404, { error: { message: 'not found' } });
  if (google.noAccess.has(id)) return send(403, { error: { message: 'The caller does not have permission' } });
  if (!sheets.has(id)) sheets.set(id, []);
  const rows = sheets.get(id);
  if (req.method === 'GET') return send(200, rows.length ? { values: [rows[0]] } : {});
  if (!req.url.includes('valueInputOption=RAW')) google.rawOnly = false;
  rows.push(...JSON.parse(body).values);
  return send(200, {});
});
await new Promise((r) => fake.listen(0, r));
const GOOGLE = `http://localhost:${fake.address().port}`;

const server = spawn(process.execPath, ['src/server.js'], {
  env: {
    ...process.env, PORT: String(PORT), REDIS_URL: '', RETENTION_CHECK_MS: '300', HISTORY_RETRY_MS: '300', GOOGLE_SHEET_ID: '',
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(account), GOOGLE_TOKEN_URL: `${GOOGLE}/token`, GOOGLE_SHEETS_URL: GOOGLE, GOOGLE_DOCS_URL: GOOGLE,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
const stop = () => { server.kill(); fake.close(); };
process.on('exit', stop);

async function call(method, path, token, body) {
  const res = await fetch(API + path, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}
const must = async (...args) => {
  const r = await call(...args);
  assert.ok(r.status >= 200 && r.status < 300, `${args[0]} ${args[1]}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};
const refused = async (status, ...args) => {
  const r = await call(...args);
  assert.equal(r.status, status, `${args[0]} ${args[1]}: ${JSON.stringify(r.data)}`);
  return r.data?.error;
};

try {
  assert.ok(await waitFor(async () => (await fetch(`${API}/health`).catch(() => null))?.ok), `server did not start:\n${serverLog}`);
  const owner = (await must('POST', '/api/owner/login', null, { password: process.env.OWNER_PASSWORD })).token;
  const stamp = Date.now();
  const password = crypto.randomBytes(12).toString('hex');
  const newHotel = async (name) => {
    await must('POST', '/api/owner/hotels', owner, { name: `${name} ${stamp}`, adminName: 'Meera Admin', adminLogin: `${name}${stamp}`.toLowerCase(), adminPassword: password, paidUntil: '2030-12-31' });
    return (await must('POST', '/api/auth/staff/login', null, { email: `${name}${stamp}`.toLowerCase(), password })).token;
  };
  const admin = await newHotel('History');
  const other = await newHotel('Other');
  await must('POST', '/api/staff/users', admin, { name: 'Ravi Desk', login: `ravi${stamp}`, password, role: 'reception', floors: '' });
  const ravi = (await must('POST', '/api/auth/staff/login', null, { email: `ravi${stamp}`, password })).token;
  const history = (q = '') => must('GET', `/api/staff/history${q}`, admin);

  // ---- a stay with a bit of everything ----
  const checkIn = async (number, guestName, guestPhone = '') => {
    const rooms = await must('GET', '/api/staff/rooms', admin);
    const room = rooms.find((r) => r.number === number) ?? await must('POST', '/api/staff/rooms', admin, { number });
    const s = await must('POST', `/api/staff/rooms/${room.id}/checkin`, ravi, { guestName, guestLogin: `g${number}`, guestPhone });
    const token = (await must('POST', '/api/auth/guest/login', null, { room: new URL(s.link).searchParams.get('room'), guestId: `g${number}`, code: s.code })).token;
    return { id: s.stay.id, token };
  };
  const dish = await must('POST', '/api/staff/dining/items', admin, { category: 'Main', name: 'Dal Tadka', price_paise: 22000 });
  const asha = await checkIn('101', '=Asha Fictional', '+91 98765 00001');
  const request = await must('POST', '/api/guest/requests', asha.token, { type: 'amenities', details: '2 towels' });
  await must('PATCH', `/api/staff/requests/${request.id}`, ravi, { status: 'in_progress' });
  await must('PATCH', `/api/staff/requests/${request.id}`, ravi, { status: 'done' });
  const order = await must('POST', '/api/guest/orders', asha.token, { items: [{ id: dish.id, quantity: 2 }] });
  await must('PATCH', `/api/staff/dining/orders/${order.id}`, ravi, { status: 'delivered' });
  await must('POST', `/api/staff/billing/stays/${asha.id}/charges`, ravi, { kind: 'extra', description: 'Laundry', amountPaise: 15000 });
  const bill = await must('POST', `/api/staff/billing/stays/${asha.id}/charges`, admin, { kind: 'extra', description: 'By mistake', amountPaise: 99900 });
  await must('DELETE', `/api/staff/billing/charges/${bill.items.find((i) => i.description === 'By mistake').id}`, admin);
  await must('POST', '/api/guest/payments', asha.token, {});
  const [pending] = await must('GET', '/api/staff/billing/payments/pending', ravi);
  await must('POST', `/api/staff/billing/payments/${pending.id}/confirm`, ravi, {});

  let list = await history();
  const stays = list.groups.filter((g) => g.stay);
  assert.equal(stays.length, 1, 'a stay is one row');
  assert.equal(stays[0].key, `stay-${asha.id}`);
  assert.equal(stays[0].stay.guestName, '=Asha Fictional');
  assert.equal(stays[0].stay.balancePaise, 0);
  assert.match(stays[0].stay.items, /2× Dal Tadka.*Laundry/);
  assert.doesNotMatch(stays[0].stay.items, /mistake/);
  assert.deepEqual([...stays[0].people].sort(), ['Meera Admin', 'Ravi Desk']);
  ok('a guest stay is one row, with the bill, what is due and who worked on it');

  const lines = await must('GET', `/api/staff/history/stay-${asha.id}`, admin);
  assert.deepEqual(lines.map((l) => [l.action, l.who]), [
    ['Checked in', 'Ravi Desk'], ['Extra amenities request', 'Guest'], ['Extra amenities request accepted', 'Ravi Desk'], ['Extra amenities request done', 'Ravi Desk'],
    [`Order #${order.id} placed`, 'Guest'], [`Order #${order.id} delivered`, 'Ravi Desk'], ['Added to the bill', 'Ravi Desk'], ['Added to the bill', 'Meera Admin'],
    ['Removed from the bill', 'Meera Admin'], ['Guest says they paid', 'Guest'], ['Payment confirmed', 'Ravi Desk'],
  ]);
  assert.match(lines[4].detail, /2× Dal Tadka, ₹440/);
  ok('opening it shows every step in order, and who did it');

  // ---- other work: one row a day ----
  const settings = await must('GET', '/api/staff/settings', admin);
  await must('PUT', '/api/staff/settings', admin, settings); // nothing changed: no line
  await must('PUT', '/api/staff/settings', admin, { ...settings, upi_id: 'fictional@okaxis' });
  await must('PATCH', `/api/staff/dining/items/${dish.id}`, admin, { available: false });
  await must('PATCH', `/api/staff/dining/items/${dish.id}`, admin, { available: true });
  list = await history();
  const menu = list.groups.filter((g) => g.area === 'menu');
  assert.equal(menu.length, 1);
  assert.equal(menu[0].summary, 'Dish added, Sold out, Back on the menu');
  const setLines = await must('GET', `/api/staff/history/${list.groups.find((g) => g.area === 'settings').key}`, admin);
  assert.deepEqual(setLines.map((l) => l.detail), ['UPI ID: none to fictional@okaxis']);
  const team = await must('GET', `/api/staff/history/${list.groups.find((g) => g.area === 'team').key}`, admin);
  assert.ok(!JSON.stringify(team).includes(password), 'passwords are never in the history');
  ok('menu, settings and team changes are one row a day, with the old and new value');

  // ---- who may see it ----
  await refused(403, 'GET', '/api/staff/history', ravi);
  await refused(403, 'GET', '/api/staff/history/sheet', ravi);
  await refused(404, 'GET', `/api/staff/history/stay-${asha.id}`, other);
  await refused(400, 'GET', '/api/staff/history/menu-2026-10-14%27%20OR%201=1', admin);
  assert.ok((await must('GET', '/api/staff/history', other)).groups.every((g) => !g.stay));
  ok('only the admin sees it, and only their own hotel');

  // ---- the sheet ----
  const link = (id) => `https://docs.google.com/spreadsheets/d/${id}/edit?gid=0`;
  const [A, B, C] = ['A', 'B', 'C'].map((x) => `${x}${stamp}`.padEnd(40, 'x'));
  const connect = (l, token = admin) => must('PUT', '/api/staff/history/sheet', token, { link: l });
  await refused(400, 'PUT', '/api/staff/history/sheet', admin, { link: 'https://evil.example/x' });
  google.public.add(A);
  assert.match(await refused(409, 'PUT', '/api/staff/history/sheet', admin, { link: link(A) }), /Restricted/);
  assert.equal(sheets.size, 0, 'nothing was written to a sheet everyone can open');
  google.public.clear();
  google.noAccess.add(A);
  assert.match(await refused(409, 'PUT', '/api/staff/history/sheet', admin, { link: link(A) }), /Share the sheet with history-test@/);
  google.noAccess.clear();
  assert.equal((await must('GET', '/api/staff/history/sheet', admin)).link, '');
  ok('a wrong link, a sheet everyone can open and a sheet that is not shared with the app are refused');

  let state = await connect(link(A));
  assert.equal(state.waiting, 0);
  assert.equal(sheets.get(A).length, 1, 'only the heading: the guest is still here');
  assert.match(await refused(409, 'PUT', '/api/staff/history/sheet', other, { link: link(A) }), /already used/);
  await must('POST', `/api/staff/stays/${asha.id}/checkout`, ravi);
  assert.ok(await waitFor(() => sheets.get(A).length === 2), serverLog);
  const [head, row] = sheets.get(A);
  const cell = (r, name) => r[head.indexOf(name)];
  const total = stays[0].stay.totalPaise / 100;
  assert.deepEqual(['Room', 'Guest name', 'Phone', 'Bill total', 'Paid', 'Still due', 'Paid by', 'Status'].map((n) => cell(row, n)), ['101', '=Asha Fictional', '+91 98765 00001', total, total, 0, 'UPI', 'Paid']);
  assert.match(cell(row, 'Checked out'), /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.ok(google.rawOnly, 'text is never turned into a formula');
  ok('checking out saves the stay in the hotel\'s sheet: one row with guest, items, total and paid');

  google.failing = true;
  await must('POST', `/api/staff/billing/payments/${pending.id}/reject`, ravi, {});
  assert.ok(await waitFor(async () => (await must('GET', '/api/staff/history/sheet', admin)).error));
  state = await must('GET', '/api/staff/history/sheet', admin);
  assert.equal(state.waiting, 1);
  google.failing = false;
  assert.ok(await waitFor(() => sheets.get(A).length === 3));
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(sheets.get(A).length, 3, 'saved once');
  const fix = sheets.get(A)[2];
  assert.deepEqual(['Bill total', 'Paid', 'Still due', 'Status'].map((n) => cell(fix, n)), [0, -total, total, 'Due']);
  ok('Google down: it waits and saves once later; a payment undone after check-out adds a row with the difference');

  const ben = await checkIn('102', 'Ben Fictional');
  await must('POST', `/api/staff/stays/${ben.id}/checkout`, ravi);
  assert.ok(await waitFor(() => sheets.get(A).length === 4));
  assert.equal(cell(sheets.get(A)[3], 'Status'), 'No bill');
  await connect(link(B));
  assert.equal(sheets.get(B).length, 3, 'heading + both stays');
  await connect(link(B));
  assert.equal(sheets.get(B).length, 3, 'pressing Save again adds nothing');
  assert.equal((await connect('')).link, '');
  await connect(link(C), other);
  assert.equal(sheets.get(C).length, 1, 'another hotel never gets these guests');
  ok('a new sheet gets every past stay from the start, once; another hotel gets none of them');

  // ---- stays from before the history existed ----
  const before = await must('GET', `/api/staff/history/stay-${asha.id}`, admin);
  await pool.query('DELETE FROM activity_log WHERE stay_id = $1', [asha.id]);
  for (let i = 0; i < 2; i++) await promisify(execFile)(process.execPath, ['src/db/migrate.js']);
  const after = await must('GET', `/api/staff/history/stay-${asha.id}`, admin);
  for (const action of ['Checked in', `Order #${order.id} placed`, 'Added to the bill', 'Removed from the bill', 'Guest says they paid', 'Payment not received', 'Checked out']) {
    assert.ok(after.some((l) => l.action === action), `${action} in ${JSON.stringify(after)}`);
  }
  assert.equal(after.filter((l) => l.action === 'Checked in').length, 1, 'filled in once');
  assert.ok(after.length <= before.length);
  ok('older stays get their history from what was stored, once');

  // ---- paging ----
  await pool.query(`INSERT INTO activity_log (hotel_id, area, action, created_at) SELECT hotel_id, 'menu', 'Dish changed', now() - n * interval '1 day' FROM stays, generate_series(60, 1, -1) n WHERE id = $1`, [asha.id]);
  const page1 = await history();
  const page2 = await history(`?before=${page1.groups.at(-1).last}`);
  assert.equal(page1.groups.length, 40);
  assert.equal(page1.more, true);
  assert.equal(page2.more, false);
  const keys = [...page1.groups, ...page2.groups].map((g) => g.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.length >= 60);
  ok('older rows come 40 at a time, none twice');

  console.log('All history checks passed.');
} finally {
  stop();
  await pool.end();
}
