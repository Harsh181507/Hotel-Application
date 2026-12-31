// Subscriptions end to end: owner page, suspend/resume, expiry with grace,
// payments, live connections cut off, and the CSV download.
// Start the app with OWNER_PASSWORD set, then:
//   OWNER_PASSWORD=... npm run test:subscriptions
// Creates a temporary hotel "Sub Test <time>" and leaves it suspended.
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';
import { pool } from '../src/db/pool.js';

const API = process.env.API_URL || `http://localhost:${process.env.PORT || 4000}`;
const OWNER = process.env.OWNER_PASSWORD;
const GRACE = Number(process.env.SUBSCRIPTION_GRACE_DAYS || 3);
const ok = (msg) => console.log(`  ok  ${msg}`);

async function call(method, path, { token, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* CSV */ }
  return { status: res.status, data };
}
const must = async (p, status = 200) => {
  const r = await p;
  if (status < 300) assert.ok(r.status >= 200 && r.status < 300, `${r.status} ${JSON.stringify(r.data)}`);
  else assert.equal(r.status, status, JSON.stringify(r.data));
  return r.data;
};
const connect = (token) => new Promise((resolve, reject) => {
  const s = io(API, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
  s.on('connect', () => resolve(s));
  s.on('connect_error', reject);
});
const waitFor = async (check, ms = 8000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
  return true;
};
const { rows: [{ today }] } = await pool.query(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS today`);
const shift = (days) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const addMonths = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + n);
  if (d.getUTCDate() !== day) d.setUTCDate(0); // 31 January + 3 months = 30 April, like the database
  return d.toISOString().slice(0, 10);
};

try {
  assert.ok(OWNER, 'set OWNER_PASSWORD');

  // ---- owner login ----
  await must(call('POST', '/api/owner/login', { body: { password: 'wrong-password-123' } }), 401);
  const { token: owner } = await must(call('POST', '/api/owner/login', { body: { password: OWNER } }));
  await must(call('GET', '/api/owner/hotels'), 401);
  ok('owner page needs the owner password');

  // ---- new hotel ----
  const stamp = Date.now();
  const login = `subtest${stamp}`;
  const hotel = await must(call('POST', '/api/owner/hotels', {
    token: owner,
    body: {
      name: `Sub Test ${stamp}`, adminLogin: login, adminPassword: 'TestHotel123!', monthlyFeeRupees: 2999, paidUntil: shift(10),
      maxRooms: 5, roomFeeRupees: 600,
    },
  }), 201);
  assert.equal(hotel.status, 'active');
  assert.equal(hotel.daysLeft, 10);
  assert.equal(hotel.monthlyFeeRupees, 2999);
  assert.equal(hotel.maxRooms, 5);
  assert.equal(hotel.roomFeeRupees, 600);
  ok(`hotel created, paid until ${hotel.paidUntil} (10 days left)`);

  // Hotel staff and a guest
  const { token: staff } = await must(call('POST', '/api/auth/staff/login', { body: { email: login, password: 'TestHotel123!' } }));
  await must(call('GET', '/api/owner/hotels', { token: staff }), 401);
  ok("the hotel's own admin cannot open the owner API");
  const room = await must(call('POST', '/api/staff/rooms', { token: staff, body: { number: '901' } }), 201);
  const checkin = await must(call('POST', `/api/staff/rooms/${room.id}/checkin`, { token: staff, body: { guestName: 'Test Guest', guestLogin: 'tg901' } }), 201);
  const qr = new URL(checkin.link).searchParams.get('room');
  const guestLogin = () => call('POST', '/api/auth/guest/login', { body: { room: qr, guestId: 'tg901', code: checkin.code } });
  const { token: guest } = await must(guestLogin());
  let sub = await must(call('GET', '/api/staff/subscription', { token: staff }));
  assert.equal(sub.status, 'active');
  ok('staff and guest can use the app');

  // Settings can't touch the subscription
  await call('PUT', '/api/staff/settings', { token: staff, body: { paid_until: '2099-01-01', paidUntil: '2099-01-01', suspended: false } });
  const { rows: [raw] } = await pool.query('SELECT paid_until::text AS p FROM hotels WHERE id = $1', [hotel.id]);
  assert.equal(raw.p, shift(10));
  ok('hotel settings cannot change the end date');

  // ---- room limit ----
  let plan = await must(call('PATCH', `/api/owner/hotels/${hotel.id}`, { token: owner, body: { maxRooms: 2, reason: 'test plan' } }));
  assert.equal(plan.maxRooms, 2);
  await must(call('POST', '/api/staff/rooms', { token: staff, body: { number: '902' } }), 201);
  const full = await call('POST', '/api/staff/rooms', { token: staff, body: { number: '903' } });
  assert.equal(full.status, 403);
  assert.match(full.data.error, /allows 2 rooms/);
  // Two at once while one place is free: only one may get it.
  plan = await must(call('PATCH', `/api/owner/hotels/${hotel.id}`, { token: owner, body: { maxRooms: 3 } }));
  const race = await Promise.all(['904', '905', '906'].map((n) => call('POST', '/api/staff/rooms', { token: staff, body: { number: n } })));
  assert.deepEqual(race.map((x) => x.status).sort(), [201, 403, 403]);
  sub = await must(call('GET', '/api/staff/subscription', { token: staff }));
  assert.equal(sub.maxRooms, 3);
  assert.equal(sub.roomsUsed, 3);
  ok('room limit: the hotel cannot add rooms past its plan, even several at once');

  // ---- suspend: everything stops at once ----
  const staffSock = await connect(staff);
  const guestSock = await connect(guest);
  let staffDropped = false;
  let guestDropped = false;
  staffSock.on('disconnect', () => { staffDropped = true; });
  guestSock.on('disconnect', () => { guestDropped = true; });
  const seeded = (await must(call('GET', '/api/owner/hotels', { token: owner }))).hotels.find((h) => h.id !== hotel.id);

  let h = await must(call('PATCH', `/api/owner/hotels/${hotel.id}`, { token: owner, body: { suspended: true, reason: 'test' } }));
  assert.equal(h.status, 'suspended');
  assert.ok(await waitFor(() => staffDropped && guestDropped), 'open connections were not closed');
  ok('suspend closes open staff and guest screens immediately');
  let r = await call('GET', '/api/staff/requests', { token: staff });
  assert.equal(r.status, 401); assert.match(r.data.error, /paused/);
  r = await call('GET', '/api/guest/messages', { token: guest });
  assert.equal(r.status, 401); assert.match(r.data.error, /unavailable/);
  r = await call('POST', '/api/auth/staff/login', { body: { email: login, password: 'TestHotel123!' } });
  assert.equal(r.status, 403); assert.match(r.data.error, /paused/);
  r = await call('POST', '/api/auth/staff/login', { body: { email: login, password: 'wrong-pass-1' } });
  assert.equal(r.status, 401, 'wrong password must not reveal the paused state');
  assert.equal((await guestLogin()).status, 403);
  assert.equal((await call('GET', `/api/auth/room/${qr}`)).status, 403);
  await assert.rejects(connect(staff), /paused/);
  ok('suspended: requests, logins, room QR and live connections all refused');
  if (seeded) {
    const other = await call('POST', '/api/auth/staff/login', { body: { email: process.env.SEED_ADMIN_EMAIL || 'admin@anemos.local', password: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!' } });
    assert.equal(other.status, 200, 'another hotel was affected');
    ok('other hotels keep working');
  }

  h = await must(call('PATCH', `/api/owner/hotels/${hotel.id}`, { token: owner, body: { suspended: false } }));
  assert.equal(h.status, 'active');
  await must(call('GET', '/api/staff/requests', { token: staff }));
  await must(guestLogin());
  ok('resume: the same logins work again, nothing lost');

  // ---- expiry with grace ----
  h = await must(call('PATCH', `/api/owner/hotels/${hotel.id}`, { token: owner, body: { paidUntil: shift(-1), reason: 'test grace' } }));
  assert.equal(h.status, 'grace');
  sub = await must(call('GET', '/api/staff/subscription', { token: staff }));
  assert.equal(sub.status, 'grace');
  ok(`1 day after the end date: still working (grace, ${GRACE} days)`);

  h = await must(call('PATCH', `/api/owner/hotels/${hotel.id}`, { token: owner, body: { paidUntil: shift(-GRACE), reason: 'test last grace day' } }));
  assert.equal(h.status, 'grace');
  await must(call('GET', '/api/staff/requests', { token: staff }));
  ok('last day of grace: still working');

  // The date passes by itself (no owner action): the background check closes open screens.
  const sock2 = await connect(staff);
  let dropped2 = false;
  sock2.on('disconnect', () => { dropped2 = true; });
  await pool.query('UPDATE hotels SET paid_until = $2 WHERE id = $1', [hotel.id, shift(-GRACE - 1)]);
  assert.equal((await call('GET', '/api/staff/requests', { token: staff })).status, 401);
  assert.ok(await waitFor(() => dropped2, 70_000), 'background check did not close the connection');
  ok('grace over: refused, and the background check closed open screens');
  const listed = (await must(call('GET', '/api/owner/hotels', { token: owner }))).hotels.find((x) => x.id === hotel.id);
  assert.equal(listed.status, 'expired');

  // ---- payments ----
  h = await must(call('POST', `/api/owner/hotels/${hotel.id}/payments`, {
    token: owner, body: { amountRupees: 2999, months: 1, paidOn: today, reference: 'UPI 4123 5567 8899' },
  }), 201);
  assert.equal(h.paidUntil, addMonths(today, 1));
  assert.equal(h.status, 'active');
  await must(call('GET', '/api/staff/requests', { token: staff }));
  ok(`late payment counts from the payment day: now paid until ${h.paidUntil}, working again`);

  const before = h.paidUntil;
  h = await must(call('POST', `/api/owner/hotels/${hotel.id}/payments`, {
    token: owner, body: { amountRupees: 8997, months: 3, paidOn: today, reference: '=HYPERLINK("x")' },
  }), 201);
  assert.equal(h.paidUntil, addMonths(before, 3));
  ok(`early payment adds to the end date: ${before} + 3 months = ${h.paidUntil}`);

  await must(call('POST', `/api/owner/hotels/${hotel.id}/payments`, { token: owner, body: { amountRupees: 1, months: 0, paidOn: today } }), 400);
  await must(call('POST', `/api/owner/hotels/${hotel.id}/payments`, { token: owner, body: { amountRupees: 1, months: 1, paidOn: '2027-02-30' } }), 400);
  ok('bad months and impossible dates are rejected');

  // ---- history + CSV ----
  const log = await must(call('GET', `/api/owner/hotels/${hotel.id}/log`, { token: owner }));
  assert.deepEqual(
    log.map((l) => l.kind).reverse(),
    ['created', 'plan_change', 'plan_change', 'suspended', 'resumed', 'date_change', 'date_change', 'payment', 'payment'],
  );
  const csv = await must(call('GET', `/api/owner/log.csv?hotel=${hotel.id}`, { token: owner }));
  const lines = csv.trim().split('\r\n');
  assert.ok(lines[0].startsWith('"Recorded at"'));
  // fetch().text() hides the byte-order mark, so check the raw bytes for it.
  const bytes = new Uint8Array(await (await fetch(`${API}/api/owner/log.csv?hotel=${hotel.id}`, { headers: { authorization: `Bearer ${owner}` } })).arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xEF, 0xBB, 0xBF], 'CSV must start with a UTF-8 BOM for Excel');
  assert.equal(lines.length, 10);
  assert.ok(csv.includes('"\'=HYPERLINK(""x"")"'), 'formula not neutralised');
  ok('history keeps every change; CSV download has all rows and is safe for Excel');

  // Leave the test hotel switched off.
  await must(call('PATCH', `/api/owner/hotels/${hotel.id}`, { token: owner, body: { suspended: true, reason: 'test finished' } }));
  [staffSock, guestSock, sock2].forEach((s) => s.close());
  console.log('\nAll subscription checks passed.');
} finally {
  await pool.end();
}
