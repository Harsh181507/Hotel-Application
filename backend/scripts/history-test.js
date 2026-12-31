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
const tabsOf = (id) => [...sheets.keys()].filter((k) => k.startsWith(`${id}|`)).map((k) => k.slice(id.length + 1));
const google = { public: new Set(), noAccess: new Set(), failing: false, rawOnly: true };
const fake = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (req.url === '/token') return send(200, { access_token: 'fake', expires_in: 3600 });
  const exported = /^\/spreadsheets\/d\/([\w-]+)\/export/.exec(req.url);
  if (exported) return google.public.has(exported[1]) ? send(200, {}) : send(401, {});
  if (google.failing) return send(503, { error: { message: 'The service is currently unavailable.' } });
  const url = decodeURIComponent(req.url);
  const tabIn = (range) => /^'([^']+)'!/.exec(range)?.[1]; // the other tabs are kept as "<id>|Kitchen"
  const own = /^\/v4\/spreadsheets\/([\w-]+)(\?|:batchUpdate)/.exec(url);
  if (own && google.noAccess.has(own[1])) return send(403, { error: { message: 'The caller does not have permission' } });
  if (own?.[2] === '?') return send(200, { sheets: ['Sheet1', ...tabsOf(own[1])].map((title) => ({ properties: { title, sheetId: title } })) });
  if (own) {
    for (const { addSheet, updateSheetProperties: change } of JSON.parse(body).requests) {
      if (addSheet) { const key = `${own[1]}|${addSheet.properties.title}`; assert.ok(!sheets.has(key)); sheets.set(key, []); } else {
        const from = `${own[1]}|${change.properties.sheetId}`;
        sheets.set(`${own[1]}|${change.properties.title}`, sheets.get(from)); sheets.delete(from);
      }
    }
    return send(200, {});
  }
  const [, book, what] = /^\/v4\/spreadsheets\/([\w-]+)\/values:(batchGet|batchUpdate)/.exec(req.url) ?? [];
  if (book) {
    const grid0 = sheets.get(book) ?? [];
    const gridOf = (range) => (tabIn(range) ? sheets.get(`${book}|${tabIn(range)}`) ?? [] : grid0);
    const cells = (range) => { // "A1:O1", "A2:O"
      const plain = range.replace(/^'[^']+'!/, '');
      const [, c1, r1, c2, r2] = /^([A-Z])(\d+):([A-Z])(\d*)$/.exec(plain) ?? /^([A-Z])(\d+)()()$/.exec(plain);
      return { c1: c1.charCodeAt(0) - 65, r1: Number(r1) - 1, c2: (c2 || c1).charCodeAt(0) - 64, r2: r2 ? Number(r2) : gridOf(range).length };
    };
    if (what === 'batchGet') {
      return send(200, { valueRanges: new URL(req.url, 'http://x').searchParams.getAll('ranges').map((r) => { const c = cells(r); return { values: gridOf(r).slice(c.r1, c.r2).map((row) => row.slice(c.c1, c.c2)) }; }) });
    }
    const change = JSON.parse(body);
    if (change.valueInputOption !== 'RAW') google.rawOnly = false;
    for (const { range, values } of change.data) { const c = cells(range); values.forEach((v, i) => v.forEach((x, k) => { (gridOf(range)[c.r1 + i] ??= [])[c.c1 + k] = x; })); }
    return send(200, {});
  }
  let [, id, inTab] = /^\/v4\/spreadsheets\/([\w-]+)\/values\/(?:'([^']+)'!)?A1/.exec(url) ?? [];
  if (!id) return send(404, { error: { message: 'not found' } });
  if (google.noAccess.has(id)) return send(403, { error: { message: 'The caller does not have permission' } });
  if (inTab) { id += `|${inTab}`; if (!sheets.has(id)) return send(400, { error: { message: 'Unable to parse range' } }); }
  if (!sheets.has(id)) sheets.set(id, []);
  const rows = sheets.get(id);
  if (req.method === 'GET') return send(200, rows.length ? { values: [rows[0]] } : {});
  if (!req.url.includes('valueInputOption=RAW')) google.rawOnly = false;
  rows.push(...JSON.parse(body).values);
  return send(200, {});
});
await new Promise((r) => fake.listen(0, r));
const GOOGLE = `http://localhost:${fake.address().port}`;

const startServer = () => spawn(process.execPath, ['src/server.js'], {
  env: {
    ...process.env, PORT: String(PORT), REDIS_URL: '', RETENTION_CHECK_MS: '300', HISTORY_RETRY_MS: '300', CLEANUP_MS: '300', GOOGLE_SHEET_ID: '',
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(account), GOOGLE_TOKEN_URL: `${GOOGLE}/token`, GOOGLE_SHEETS_URL: GOOGLE, GOOGLE_DOCS_URL: GOOGLE,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
let server;
const boot = () => { server = startServer(); for (const out of [server.stdout, server.stderr]) out.on('data', (d) => { serverLog += d; }); };
boot();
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

  // ---- old records ----
  const D = `D${stamp}`.padEnd(40, 'x');
  const keep = (k, token = admin) => must('PUT', '/api/staff/history/keep', token, { keep: k });
  const left = async (id) => (await pool.query('SELECT 1 FROM stays WHERE id = $1', [id])).rowCount === 1;
  const n = async (table, id) => (await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE stay_id = $1`, [id])).rows[0].n;
  assert.equal((await must('GET', '/api/staff/history/keep', admin)).keep, '7d', '7 days at first');
  await refused(403, 'GET', '/api/staff/history/keep', ravi);
  await refused(403, 'GET', '/api/staff/history/sales', ravi);
  await refused(400, 'PUT', '/api/staff/history/keep', admin, { keep: '2' });
  await keep('');
  const back = (id, days) => pool.query(`UPDATE stays SET checked_in_at = now() - make_interval(days => $2 + 1), checked_out_at = now() - make_interval(days => $2) WHERE id = $1`, [id, days]);
  // A finished stay: 440 for food, paid 200 cash and the rest by UPI.
  const finished = async (number, name, days, { pay = true } = {}) => {
    const s = await checkIn(number, name, '+91 98765 00009');
    const o = await must('POST', '/api/guest/orders', s.token, { items: [{ id: dish.id, quantity: 2 }], note: 'less spicy' });
    await must('PATCH', `/api/staff/dining/orders/${o.id}`, ravi, { status: 'preparing' });
    await must('PATCH', `/api/staff/dining/orders/${o.id}`, ravi, { status: 'delivered' });
    await must('POST', '/api/guest/requests', s.token, { type: 'amenities', details: 'Towels' });
    if (pay) for (const [method, amount] of [['cash', 200], ['upi', 240]]) await pool.query(`INSERT INTO payments (hotel_id, stay_id, amount_paise, method, status, utr) SELECT hotel_id, id, $2, $3, 'confirmed', $4 FROM stays WHERE id = $1`, [s.id, amount * 100, method, method === 'upi' ? `UTR${s.id}` : null]);
    await must('POST', `/api/staff/stays/${s.id}/checkout`, ravi);
    await back(s.id, days);
    return s.id;
  };
  const [old, fresh, unpaid, removed, changed] = [
    await finished('201', 'Old Fictional', 40), await finished('202', 'Fresh Fictional', 20), await finished('203', 'Unpaid Fictional', 40, { pay: false }),
    await finished('204', 'Removed Fictional', 40), await finished('205', 'Changed Fictional', 40),
  ];
  const here = await checkIn('206', 'Here Fictional');
  await must('POST', '/api/guest/requests', here.token, { type: 'amenities', details: 'Towels' });
  const recent = await finished('207', 'Recent Fictional', 2);
  const justLeft = await finished('208', 'Just Left Fictional', 0);
  // Two rooms cleaned: one two days ago, one now. Each has its record and its history line.
  for (const days of [2, 0]) {
    await pool.query(`INSERT INTO hk_cleanings (hotel_id, room_id, finished_at) SELECT hotel_id, room_id, now() - make_interval(days => $2) FROM stays WHERE id = $1`, [recent, days]);
    await pool.query(`INSERT INTO activity_log (hotel_id, area, action, detail, created_at) SELECT hotel_id, 'housekeeping', 'Cleaning finished', $3, now() - make_interval(days => $2) FROM stays WHERE id = $1`, [recent, days, `Room test-${days}`]);
  }
  const cleaned = async () => (await pool.query('SELECT count(*)::int AS n FROM hk_cleanings c JOIN stays s ON s.room_id = c.room_id WHERE s.id = $1', [recent])).rows[0].n;
  const cleanLines = async () => (await pool.query(`SELECT detail FROM activity_log WHERE detail LIKE 'Room test-%' ORDER BY detail`)).rows.map((r) => r.detail).join();

  // Always on, without a sheet: notes and routine lines after 24 hours, requests and cleaning records too.
  assert.ok(await waitFor(async () => await n('requests', old) === 0 && await cleaned() === 1 && !(await pool.query(`SELECT 1 FROM orders WHERE stay_id = $1 AND note <> ''`, [recent])).rowCount));
  const actions = async (id) => (await must('GET', `/api/staff/history/stay-${id}`, admin)).map((l) => l.action).join();
  await new Promise((r) => setTimeout(r, 1500));
  assert.match(await actions(recent), /Order #\d+ placed/, 'no sheet: history stays');
  assert.match(await actions(old), /Extra amenities request/);
  assert.deepEqual([await n('requests', recent), await n('requests', here.id), await n('requests', justLeft), await n('orders', old)], [0, 1, 1, 1]);
  assert.match(await actions(recent), /Extra amenities request/);
  assert.equal(await cleanLines(), 'Room test-0,Room test-2', 'no sheet: the lines stay');
  assert.ok(await left(old), 'no sheet: nothing is deleted');
  const pic = async (days) => (await pool.query(`INSERT INTO images (hotel_id, mime, data, created_at) SELECT hotel_id, 'image/png', 'x', now() - make_interval(days => $2) FROM stays WHERE id = $1 RETURNING id`, [old, days])).rows[0].id;
  const pics = [await pic(2), await pic(2), await pic(2), await pic(0)];
  await pool.query('UPDATE menu_items SET image_id = $2 WHERE id = $1', [dish.id, pics[1]]);
  await pool.query('UPDATE hotels SET payment_qr_image_id = $2 WHERE id = (SELECT hotel_id FROM stays WHERE id = $1)', [old, pics[2]]);
  const picsLeft = async () => (await pool.query('SELECT id FROM images WHERE id = ANY($1::int[]) ORDER BY id', [pics])).rows.map((r) => r.id);
  await pool.query(`UPDATE images SET created_at = now() - interval '3 days' WHERE id = $1`, [pics[0]]);
  assert.ok(await waitFor(async () => (await picsLeft()).length === 3));
  assert.deepEqual(await picsLeft(), pics.slice(1), 'the dish photo, the payment QR and a new picture stay');
  ok('always on: notes, requests and cleaning records go after 24 hours, unused photos too; without a sheet no history is deleted');

  // Ratings given in the app before guests were sent to Google are not in the sheet; their history line must not hold anything up.
  await pool.query(`UPDATE feedback SET rating = 5, comment = 'Lovely', submitted_at = now() WHERE stay_id = $1`, [old]);
  await pool.query(`INSERT INTO activity_log (hotel_id, stay_id, by_guest, action, detail) SELECT hotel_id, id, true, 'Feedback: 5 of 5 stars', 'Lovely' FROM stays WHERE id = $1`, [old]);
  const before2 = Object.fromEntries(await Promise.all([old, recent].map(async (id) => [id, await must('GET', `/api/staff/history/stay-${id}`, admin)])));
  assert.match(JSON.stringify(before2[old]), /Feedback: 5 of 5/);
  sheets.set(D, [head.slice(0, 15)]); // a sheet from before there was a column for the references
  // ...and with all lines in one tab, as it was before there was a tab for each part of the hotel.
  const oldLines = [
    ['Guest', 'Maintenance request', 'AC not cooling', 'Maintenance'], ['Guest', 'Order #7 on the way', '', 'Kitchen'], ['Guest', 'Extra amenities request done', '2 towels', 'Housekeeping'],
    ['Guest', 'Payment received', '₹500 by cash', 'Payments'], ['Guest', 'Swimming pool booking no-show', '', 'Bookings'], ['Team', 'Staff added', 'Asha, kitchen', 'Admin'], ['Guest', 'Checked in', 'Room 9', 'Front desk'],
  ].map(([part, what, detail, tab], i) => ({ tab, row: ['2026-12-01 10:00', '9', 'Older Fictional', 1, 'Ravi Desk', what, detail, part, 900000001 + i] }));
  sheets.set(`${D}|Work history`, [['Date and time', 'Room', 'Guest', 'Stay no.', 'Done by', 'What', 'Details', 'Part', 'Line no.'], ...oldLines.map((l) => l.row)]);
  google.failing = true;
  await pool.query('UPDATE hotels SET history_sheet_id = $2 WHERE id = (SELECT hotel_id FROM stays WHERE id = $1)', [old, D]);
  await new Promise((r) => setTimeout(r, 1000));
  assert.match(await actions(recent), /Order #/, 'Google down: history is not deleted');
  google.failing = false;
  const dRow = (id) => sheets.get(D).find((r) => r[5] === id);
  const TABS = ['Front desk', 'Kitchen', 'Housekeeping', 'Maintenance', 'Bookings', 'Payments', 'Admin'];
  const inTabs = (name) => sheets.get(`${D}|${name}`) ?? [];
  const work = () => [inTabs('Kitchen')[0], ...TABS.flatMap((t) => inTabs(t).slice(1)).sort((a, b) => a[8] - b[8])].filter(Boolean);
  assert.ok(await waitFor(() => dRow(recent) && dRow(old) && work().some((r) => r[3] === recent && r[5] === 'Checked out')), serverLog);
  assert.deepEqual([sheets.get(D)[0].length, cell(sheets.get(D)[0], 'UPI reference')], [16, 'UPI reference']);
  assert.equal(cell(dRow(old), 'Paid by'), 'Cash 200, UPI 240');
  assert.equal(cell(dRow(old), 'UPI reference'), `UTR${old}`);
  assert.doesNotMatch(JSON.stringify([sheets.get(D), work()]), /Lovely|Feedback/);
  ok('the sheet gets how much was paid in each way and the UPI reference, and no ratings');

  // Every line of the History page is in the tab of its part of the hotel, once, with who did it.
  assert.deepEqual(tabsOf(D).sort(), [...TABS, 'Work history (old)'].sort());
  for (const t of TABS) assert.deepEqual(inTabs(t)[0], sheets.get(`${D}|Work history (old)`)[0], t);
  for (const l of oldLines) assert.deepEqual(inTabs(l.tab).filter((r) => r[8] === l.row[8]), [l.row], l.tab);
  assert.equal(sheets.get(`${D}|Work history (old)`).length, 8, 'the old tab keeps its lines');
  const where = (what, tab) => { const got = TABS.filter((t) => inTabs(t).some((r) => what.test(r[5]))); assert.deepEqual(got, [tab], `${what}`); };
  where(/^Checked (in|out)$/, 'Front desk'); where(/^Order #/, 'Kitchen'); where(/^Dish /, 'Kitchen'); where(/amenities request/, 'Housekeeping'); where(/^Cleaning finished$/, 'Housekeeping');
  where(/^Payment |^Added to the bill$|^Guest says/, 'Payments'); where(/^(Room added|Staff added|Old records)$/, 'Admin');
  assert.equal(inTabs('Housekeeping').find((r) => r[6] === 'Room test-0')[1], 'test-0');
  assert.deepEqual(work()[0], ['Date and time', 'Room', 'Guest', 'Stay no.', 'Done by', 'What', 'Details', 'Part', 'Line no.']);
  for (const id of [old, recent]) {
    const inTab = work().filter((r) => r[3] === id);
    assert.deepEqual(inTab.map((r) => [r[8], r[4], r[5], r[6]]), before2[id].filter((l) => !l.action.startsWith('Feedback')).sort((a, b) => a.id - b.id).map((l) => [l.id, l.who, l.action, l.detail]));
  }
  assert.ok(work().some((r) => r[1] === '207' && r[2] === 'Recent Fictional' && r[4] === 'Ravi Desk' && /accepted by the kitchen/.test(r[5])));
  assert.ok(work().some((r) => r[7] === 'Settings' && r[4] === 'Meera Admin' && r[5] === 'Old records'));
  assert.equal(new Set(work().map((r) => r[8])).size, work().length);
  assert.ok(await waitFor(async () => !/Order #/.test(await actions(recent)) && !/request/.test(await actions(old))), 'saved, so routine lines go');
  assert.ok(await waitFor(async () => await cleanLines() === 'Room test-0'));
  assert.ok(work().some((r) => r[6] === 'Room test-2'));
  assert.match(await actions(recent), /Checked in.*Checked out/); assert.doesNotMatch(await actions(recent), /request/);
  assert.match(await actions(justLeft), /Extra amenities request/, 'left today: still in the app');
  assert.ok(work().some((r) => r[3] === recent && /amenities request/.test(r[5]) && r[6] === 'Towels'));
  assert.ok(!work().some((r) => r[2] === 'Other'));
  const count = work().length;
  await connect(''); await connect(link(D));
  await waitFor(async () => !(await pool.query(`SELECT 1 FROM activity_log a JOIN hotels h ON h.id = a.hotel_id WHERE h.history_sheet_id = $1 AND NOT a.in_sheet AND a.action NOT LIKE 'Feedback%'`, [D])).rowCount);
  assert.equal(new Set(work().map((r) => r[8])).size, work().length, 'the same sheet again: no line twice');
  assert.ok(work().length >= count);
  sheets.delete(`${D}|Kitchen`); // somebody deleted a tab
  await must('POST', '/api/staff/dining/items', admin, { category: 'Drinks', name: 'Masala Chai', price_paise: 4000 });
  assert.ok(await waitFor(() => inTabs('Kitchen').some((r) => r[6]?.startsWith('Masala Chai'))), `the tab is made again: ${serverLog}`);
  // The stays that came twice in the first tab are not part of what follows.
  const seen = new Set();
  sheets.set(D, sheets.get(D).filter((r) => !seen.has(r[5]) && seen.add(r[5])));
  ok('a tab for each part of the hotel: every line once with who did it, the lines of the old tab sorted in too; history is deleted from the app only after that');

  // One stay was removed from the sheet, one has another amount there.
  sheets.set(D, sheets.get(D).filter((r) => r[5] !== removed));
  dRow(changed)[10] += 1;
  dRow(old)[13] = 'Cash, UPI'; // as the previous version wrote it
  dRow(old)[15] = '';
  const salesBefore = await must('GET', '/api/staff/history/sales', admin);
  const kept = await keep('1');
  assert.equal(kept.last.stays, 1, JSON.stringify(kept));
  assert.equal(kept.last.kept, 2);
  assert.deepEqual([await left(old), await left(fresh), await left(unpaid), await left(removed), await left(changed), await left(here.id), await left(recent)], [false, true, true, true, true, true, true]);
  for (const table of ['orders', 'payments', 'charges', 'feedback', 'activity_log', 'requests', 'messages']) assert.equal(await n(table, old), 0, table);
  assert.deepEqual([cell(dRow(old), 'Paid by'), cell(dRow(old), 'UPI reference')], ['Cash 200, UPI 240', `UTR${old}`]);
  assert.ok((await must('GET', '/api/staff/dining/items', admin)).some((i) => i.id === dish.id), 'the menu stays');
  assert.ok((await must('GET', '/api/staff/rooms', admin)).some((r) => r.number === '201'), 'the room stays');
  await must('POST', '/api/auth/staff/login', null, { email: `ravi${stamp}`, password });
  ok('after 1 month a stay is deleted only when the sheet has the same bill; unpaid, changed, missing, newer and current stays stay');

  google.failing = true;
  await back(fresh, 50);
  assert.match((await keep('3')).last?.error ?? 'none', /none|503/);
  assert.ok((await keep('1')).last.error);
  assert.ok(await left(fresh), 'Google down: nothing is deleted');
  google.failing = false;
  const real = sheets.get(D)[0][10];
  sheets.get(D)[0][10] = 'Total';
  assert.match((await keep('1')).last.error, /headings/);
  await refused(409, 'GET', '/api/staff/history/sales', admin);
  assert.ok(await left(fresh));
  sheets.get(D)[0][10] = real;
  ok('Google down or changed headings: nothing is deleted, and Settings says why');

  // ---- monthly sales, from the sheet only ----
  const total2 = (x) => x.months.reduce((a, m) => a + m.sales, 0);
  const salesAfter = await must('GET', '/api/staff/history/sales', admin);
  assert.equal(total2(salesAfter), total2(salesBefore), 'deleting old stays changes nothing in the sales');
  assert.equal(total2(salesAfter), sheets.get(D).slice(1).reduce((a, r) => a + Math.round(r[10] * 100), 0));
  const [m0] = salesAfter.months;
  assert.equal(m0.days.reduce((a, d) => a + d.amount, 0), m0.sales);
  assert.ok(salesAfter.months.some((m) => m.methods.some((x) => x.method === 'Cash') && m.methods.some((x) => x.method === 'UPI')));
  const file = async (p) => { const r = await fetch(`${API}/api/staff/history/sales/${p}.xlsx`, { headers: { authorization: `Bearer ${admin}` } }); return { status: r.status, data: Buffer.from(await r.arrayBuffer()) }; };
  const year = Number(m0.month.slice(5)) >= 4 ? m0.month.slice(0, 4) : String(m0.month.slice(0, 4) - 1);
  for (const p of [m0.month, year]) { const f = await file(p); assert.equal(f.status, 200); assert.equal(f.data.subarray(0, 2).toString(), 'PK'); if (process.env.XLSX_DIR) (await import('node:fs')).writeFileSync(`${process.env.XLSX_DIR}/sales-${p}.xlsx`, f.data); }
  assert.deepEqual([(await file('2001-01')).status, (await file('2026-13')).status], [404, 400]);
  assert.deepEqual(await must('GET', '/api/staff/history/sales', other), { connected: true, months: [] }, 'another hotel sees none of it');
  ok('monthly sales and the Excel files come from the sheet, also for deleted stays');

  // ---- a start with nothing new to write: the tabs are made and the old tab is sorted all the same ----
  const saved = async () => (await pool.query("SELECT count(*)::int AS n FROM activity_log a JOIN hotels h ON h.id = a.hotel_id WHERE h.history_sheet_id = $1 AND NOT a.in_sheet AND a.action NOT LIKE 'Feedback%'", [D])).rows[0].n === 0;
  assert.ok(await waitFor(saved), serverLog);
  const closed = new Promise((r) => server.once('exit', r));
  server.kill();
  await closed;
  for (const t of tabsOf(D)) sheets.delete(`${D}|${t}`);
  sheets.set(`${D}|Work history`, [['Date and time', 'Room', 'Guest', 'Stay no.', 'Done by', 'What', 'Details', 'Part', 'Line no.'], ...oldLines.map((l) => l.row)]);
  boot();
  assert.ok(await waitFor(() => tabsOf(D).includes('Work history (old)')), serverLog);
  assert.deepEqual(tabsOf(D).sort(), [...TABS, 'Work history (old)'].sort());
  for (const l of oldLines) assert.deepEqual(inTabs(l.tab).slice(1), [l.row], l.tab);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(work().length, 8, 'only once');
  assert.ok(await waitFor(async () => (await fetch(`${API}/health`).catch(() => null))?.ok), serverLog);
  ok('after an update the tabs are there without anybody doing anything');
  await connect('');
  await keep('1');

  // ---- paging ----
  await pool.query(`INSERT INTO activity_log (hotel_id, area, action, created_at) SELECT hotel_id, 'menu', 'Dish changed', now() - n * interval '1 day' FROM stays, generate_series(60, 1, -1) n WHERE id = $1`, [asha.id]);
  const page1 = await history();
  const page2 = await history(`?before=${page1.groups.at(-1).last}`);
  assert.equal(page1.groups.length, 40);
  assert.equal(page1.more, true);
  assert.equal(page2.more, false);
  const keys = [...page1.groups, ...page2.groups].map((g) => g.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.length >= 60, 'without a sheet no history of other work is deleted');
  ok('older rows come 40 at a time, none twice');

  console.log('All history checks passed.');
} finally {
  stop();
  await pool.end();
}
