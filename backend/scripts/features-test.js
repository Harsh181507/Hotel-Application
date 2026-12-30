// End-to-end test of the autopilot, department tasks, escalation, in-room
// dining and the housekeeping board. Start the app first (npm run dev), then:
//   npm run test:features
// It creates temporary staff accounts and a test guest, and cleans up after.
import { io } from 'socket.io-client';
import assert from 'node:assert/strict';
import { pool } from '../src/db/pool.js';

const API = process.env.API_URL || `http://localhost:${process.env.PORT || 4000}`;
const ADMIN = { email: process.env.SEED_ADMIN_EMAIL || 'admin@anemos.local', password: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!' };
const RUN = Date.now().toString(36);

async function call(method, path, { token, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, data };
}
async function ok(method, path, opts) {
  const r = await call(method, path, opts);
  assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
const connect = (token) => new Promise((resolve, reject) => {
  const s = io(API, { auth: { token }, transports: ['websocket'], forceNew: true });
  s.on('connect', () => resolve(s));
  s.on('connect_error', reject);
});
const nextEvent = (socket, event, match = () => true, ms = 4000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { socket.off(event, on); reject(new Error(`timed out waiting for ${event}`)); }, ms);
  function on(d) { if (!match(d)) return; clearTimeout(t); socket.off(event, on); resolve(d); }
  socket.on(event, on);
});
const noEvent = (socket, event, match = () => true, ms = 1500) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { socket.off(event, on); resolve(); }, ms);
  function on(d) { if (!match(d)) return; clearTimeout(t); socket.off(event, on); reject(new Error(`unexpected ${event}: ${JSON.stringify(d).slice(0, 200)}`)); }
  socket.on(event, on);
});
const step = (name) => console.log(`  ok  ${name}`);
const section = (name) => console.log(`\n${name}`);

const admin = (await ok('POST', '/api/auth/staff/login', { body: ADMIN })).token;
const originalSettings = await ok('GET', '/api/staff/settings', { token: admin });
const created = { staff: [], stayId: null, menuSeeded: false };
const sockets = [];

try {
  await ok('PUT', '/api/staff/settings', {
    token: admin, body: { ...originalSettings, autopilot_mode: 'always', escalate_after_minutes: 1, require_inspection: false },
  });

  // ---------- Staff in every role ----------
  section('Staff roles');
  const makeStaff = async (role, floors = '', suffix = '') => {
    const login = `${role}.${RUN}${suffix}`;
    const user = await ok('POST', '/api/staff/users', { token: admin, body: { name: `Test ${role}`, login, password: 'Test-pass-123', role, floors } });
    created.staff.push(user.id);
    return { ...user, token: (await ok('POST', '/api/auth/staff/login', { body: { email: login, password: 'Test-pass-123' } })).token };
  };
  const hk = await makeStaff('housekeeping', '1');
  const kitchen = await makeStaff('kitchen');
  const maint = await makeStaff('maintenance');
  step('created housekeeping, kitchen and maintenance logins (username, no email)');

  assert.equal((await call('GET', '/api/staff/conversations', { token: hk.token })).status, 403);
  assert.equal((await call('GET', '/api/staff/rooms', { token: kitchen.token })).status, 403);
  assert.equal((await call('GET', '/api/staff/housekeeping/rooms', { token: kitchen.token })).status, 403);
  assert.equal((await call('GET', '/api/staff/dining/orders', { token: hk.token })).status, 403);
  assert.equal((await call('POST', '/api/staff/users', { token: hk.token, body: {} })).status, 403);
  step('department staff cannot see guest chats, rooms, other departments or staff accounts');

  // ---------- Guest ----------
  const rooms = await ok('GET', '/api/staff/rooms', { token: admin });
  const room = rooms.find((r) => !r.stay && /^1\d\d$/.test(r.number));
  assert.ok(room, 'need a free room on floor 1');
  const checkin = await ok('POST', `/api/staff/rooms/${room.id}/checkin`, { token: admin, body: { guestName: 'Feature Test', guestLogin: `ft${RUN}` } });
  created.stayId = checkin.stay.id;
  const qr = new URL(checkin.link).searchParams.get('room');
  const guest = (await ok('POST', '/api/auth/guest/login', { body: { room: qr, guestId: `ft${RUN}`, code: checkin.code } })).token;

  const [deskS, guestS, hkS, kitchenS, maintS] = await Promise.all([admin, guest, hk.token, kitchen.token, maint.token].map(connect));
  sockets.push(deskS, guestS, hkS, kitchenS, maintS);
  const say = (body) => ok('POST', '/api/guest/messages', { token: guest, body: { body } });

  // ---------- 1. Autopilot ----------
  section(`1. Night-desk autopilot (room ${room.number})`);
  let bot = nextEvent(guestS, 'message:new', (m) => m.sender === 'bot');
  await say('wifi ka password kya hai?');
  assert.match((await bot).body, /Password/i);
  step('answers "wifi ka password kya hai?" with the Wi-Fi answer');

  bot = nextEvent(guestS, 'message:new', (m) => m.sender === 'bot');
  let maintTask = nextEvent(maintS, 'request:new');
  const hkQuiet = noEvent(hkS, 'request:new', (q) => q.type === 'maintenance');
  await say('AC kharab hai, please fix');
  assert.match((await bot).body, /maintenance/i);
  const acRequest = await maintTask;
  assert.equal(acRequest.department, 'maintenance');
  assert.equal(acRequest.room_number, room.number);
  await hkQuiet;
  step('"AC kharab hai" becomes a maintenance task: maintenance is alerted, housekeeping is not');

  const maintList = await ok('GET', '/api/staff/requests', { token: maint.token });
  assert.ok(maintList.length && maintList.every((q) => q.department === 'maintenance'));
  const guestUpdate = nextEvent(guestS, 'message:new', (m) => m.sender === 'system' && /in progress/.test(m.body));
  const accepted = await ok('PATCH', `/api/staff/requests/${acRequest.id}`, { token: maint.token, body: { status: 'in_progress' } });
  assert.equal(accepted.assigned_to, maint.id);
  assert.equal(accepted.assigned_name, 'Test maintenance');
  await guestUpdate;
  await ok('PATCH', `/api/staff/requests/${acRequest.id}`, { token: maint.token, body: { status: 'done' } });
  const kitchenCannot = await call('PATCH', `/api/staff/requests/${acRequest.id}`, { token: kitchen.token, body: { status: 'open' } });
  assert.equal(kitchenCannot.status, 404);
  step('maintenance sees only its tasks, accepts (task becomes theirs, guest told) and finishes it');

  bot = nextEvent(guestS, 'message:new', (m) => m.sender === 'bot');
  await say('can I get a discount on my bill');
  assert.match((await bot).body, /front desk team/i);
  await noEvent(guestS, 'message:new', (m) => m.sender === 'bot', 1200).then(() => say('one more unknown question about my invoice'))
    .then(() => noEvent(guestS, 'message:new', (m) => m.sender === 'bot', 1500));
  step('unknown questions get one polite "passed to our team" reply (not repeated)');

  await ok('POST', `/api/staff/stays/${created.stayId}/messages`, { token: admin, body: { body: 'Hi! Reception here.' } });
  const quiet = noEvent(guestS, 'message:new', (m) => m.sender === 'bot', 1500);
  await say('wifi password');
  await quiet;
  step('stays quiet while a receptionist is chatting with the guest');

  // ---------- Escalation ----------
  section('Escalation');
  const towels = await ok('POST', '/api/guest/requests', { token: guest, body: { type: 'amenities', details: '2 towels' } });
  const LATE = 25_000; // the job looks every 15 seconds
  const lateFor = (token) => ok('GET', '/api/staff/late', { token }).then((l) => l.filter((x) => x.id === towels.id && x.page === 'tasks'));
  const waited = (minutes, extra = '') => pool.query(`UPDATE requests SET updated_at = now() - make_interval(mins => $2) ${extra} WHERE id = $1`, [towels.id, minutes]);
  const isTowels = (level) => (q) => q.id === towels.id && q.alert_level === level;
  await ok('PUT', '/api/staff/settings', { token: admin, body: { escalate_after_minutes: 10, finish_after_minutes: 30 } });
  assert.deepEqual(await lateFor(admin), []);

  let alerts = Promise.all([nextEvent(deskS, 'request:escalated', isTowels(1), LATE), nextEvent(hkS, 'request:escalated', isTowels(1), LATE)]);
  const notMine = noEvent(maintS, 'request:escalated', (q) => q.id === towels.id, LATE);
  await waited(11);
  const [late] = await alerts;
  assert.equal(late.room_number, room.number);
  assert.equal(late.why, 'Housekeeping has not accepted it');
  assert.equal((await lateFor(admin))[0].urgent, false);
  assert.equal((await lateFor(hk.token)).length, 1);
  assert.equal((await lateFor(maint.token)).length, 0);
  assert.ok((await ok('GET', '/api/staff/requests?status=late', { token: admin })).some((q) => q.id === towels.id));
  step('nobody accepts it: the front desk and the department are alerted, and it is on the red bar');

  alerts = nextEvent(hkS, 'request:escalated', isTowels(1), LATE);
  await waited(12, ", alerted_at = now() - interval '6 minutes'");
  await alerts;
  alerts = nextEvent(deskS, 'request:escalated', isTowels(2), LATE);
  await waited(21);
  await alerts;
  assert.equal((await lateFor(admin))[0].urgent, true);
  step('it pings again every 5 minutes, and becomes urgent after twice the time');

  await ok('PATCH', `/api/staff/requests/${towels.id}`, { token: hk.token, body: { status: 'in_progress' } });
  assert.deepEqual(await lateFor(admin), [], 'accepting it stops the alarm');
  const colleague = await makeStaff('housekeeping', '', 'two');
  const colleagueS = await connect(colleague.token); sockets.push(colleagueS);
  const colleagueQuiet = noEvent(colleagueS, 'request:escalated', isTowels(1), LATE);
  alerts = Promise.all([nextEvent(deskS, 'request:escalated', isTowels(1), LATE), nextEvent(hkS, 'request:escalated', isTowels(1), LATE)]);
  await waited(31);
  assert.equal((await alerts)[0].why, 'Test housekeeping accepted it, but it is not done');
  assert.equal((await lateFor(hk.token))[0].why, 'You accepted it, but it is not done');
  assert.equal((await lateFor(colleague.token)).length, 0);
  alerts = nextEvent(colleagueS, 'request:escalated', isTowels(2), LATE);
  await waited(61);
  await alerts;
  await Promise.all([colleagueQuiet, notMine]);
  assert.equal((await lateFor(colleague.token)).length, 1);
  step('accepted but not done: pings the person who has it and the front desk, then the whole department');

  await ok('PATCH', `/api/staff/requests/${towels.id}`, { token: hk.token, body: { status: 'done' } });
  assert.deepEqual(await lateFor(admin), []);
  await ok('PUT', '/api/staff/settings', { token: admin, body: { escalate_after_minutes: 1, finish_after_minutes: originalSettings.finish_after_minutes } });

  // ---------- 2. In-room dining ----------
  section('2. In-room dining');
  let items = await ok('GET', '/api/staff/dining/items', { token: admin });
  if (!items.length) {
    items = await ok('POST', '/api/staff/dining/items/sample', { token: admin });
    created.menuSeeded = true;
  }
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const img = await ok('POST', '/api/staff/dining/images', { token: admin, body: { dataUrl: png } });
  const imgRes = await fetch(API + img.url);
  assert.equal(imgRes.headers.get('content-type'), 'image/png');
  step('menu photo upload is stored and served');

  const menu = await ok('GET', '/api/guest/menu', { token: guest });
  const [a, b] = menu.filter((i) => i.available);
  const kitchenNew = nextEvent(kitchenS, 'order:new');
  const order = await ok('POST', '/api/guest/orders', {
    token: guest, body: { items: [{ id: a.id, quantity: 2 }, { id: b.id, quantity: 1 }, { id: a.id, quantity: 1 }], note: 'Less spicy' },
  });
  assert.equal(order.total_paise, a.price_paise * 3 + b.price_paise);
  assert.equal(order.items.find((i) => i.name === a.name).quantity, 3);
  assert.equal((await kitchenNew).id, order.id);
  step(`guest orders; price comes from the menu (₹${order.total_paise / 100}); kitchen screen alerted`);

  await ok('PATCH', `/api/staff/dining/items/${b.id}`, { token: kitchen.token, body: { available: false } });
  const soldOut = await call('POST', '/api/guest/orders', { token: guest, body: { items: [{ id: b.id, quantity: 1 }] } });
  assert.equal(soldOut.status, 409);
  await ok('PATCH', `/api/staff/dining/items/${b.id}`, { token: kitchen.token, body: { available: true } });
  assert.equal((await call('POST', '/api/staff/dining/items', { token: kitchen.token, body: {} })).status, 403);
  step('kitchen can mark an item sold out (guest can\'t order it) but cannot edit the menu');

  const slowOrder = Promise.all([deskS, kitchenS].map((s) => nextEvent(s, 'order:escalated', (o) => o.id === order.id, LATE)));
  const hkNotTold = noEvent(hkS, 'order:escalated', (o) => o.id === order.id, LATE);
  await pool.query("UPDATE orders SET updated_at = now() - interval '90 seconds' WHERE id = $1", [order.id]);
  assert.equal((await slowOrder)[0].why, 'The kitchen has not accepted it');
  await hkNotTold;
  assert.ok((await ok('GET', '/api/staff/late', { token: kitchen.token })).some((x) => x.page === 'orders' && x.id === order.id));
  step('an order the kitchen does not start alerts the kitchen and the front desk');

  const prep = nextEvent(guestS, 'order:updated', (o) => o.id === order.id && o.status === 'preparing');
  await ok('PATCH', `/api/staff/dining/orders/${order.id}`, { token: kitchen.token, body: { status: 'preparing' } });
  await prep;
  assert.equal((await call('POST', `/api/guest/orders/${order.id}/cancel`, { token: guest })).status, 409);
  await ok('PATCH', `/api/staff/dining/orders/${order.id}`, { token: kitchen.token, body: { status: 'on_the_way' } });
  assert.equal((await call('PATCH', `/api/staff/dining/orders/${order.id}`, { token: kitchen.token, body: { status: 'preparing' } })).status, 409);
  const slowDelivery = nextEvent(deskS, 'order:escalated', (o) => o.id === order.id && o.status === 'on_the_way', LATE);
  await pool.query("UPDATE orders SET created_at = now() - make_interval(mins => $2) WHERE id = $1", [order.id, originalSettings.finish_after_minutes + 1]);
  assert.equal((await slowDelivery).why, 'Not delivered yet');
  await ok('PATCH', `/api/staff/dining/orders/${order.id}`, { token: kitchen.token, body: { status: 'delivered' } });
  step('preparing -> on the way -> delivered, guest updated live; no cancelling once cooking, no going backwards');

  const second = await ok('POST', '/api/guest/orders', { token: guest, body: { items: [{ id: b.id, quantity: 1 }] } });
  await ok('POST', `/api/guest/orders/${second.id}/cancel`, { token: guest });
  const bill = await ok('GET', `/api/staff/stays/${created.stayId}/bill`, { token: admin });
  assert.equal(bill.total_paise, order.total_paise);
  step(`guest can cancel before cooking starts; running bill excludes cancelled orders (₹${bill.total_paise / 100})`);

  // ---------- 2b. Changing or cancelling an order, only until the kitchen accepts it ----------
  section('2b. Order changes before the kitchen accepts');
  const G = '/api/guest/orders';
  const S = '/api/staff/dining/orders';
  const place = (quantity = 2) => ok('POST', G, { token: guest, body: { items: [{ id: a.id, quantity }], note: 'Hot' } });
  const refused = async (status, method, path, token, body, text) => {
    const res = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    assert.equal(res.status, status, `${method} ${path}`);
    if (text) assert.match((await res.json()).error, text);
  };
  const chargeOf = async (id) => (await pool.query('SELECT * FROM charges WHERE order_id = $1', [id])).rows[0];

  let o = await place();
  const told = Promise.all([deskS, kitchenS].map((s) => nextEvent(s, 'order:changed', (x) => x.id === o.id)));
  const guestNotTold = noEvent(guestS, 'order:changed', (x) => x.id === o.id, 1500);
  const guestSees = nextEvent(guestS, 'order:updated', (x) => x.id === o.id);
  o = await ok('PUT', `${G}/${o.id}`, { token: guest, body: { items: [{ line: o.items[0].line, quantity: 3 }, { id: b.id, quantity: 1 }], note: 'Hot', edits: 0 } });
  assert.equal(o.total_paise, a.price_paise * 3 + b.price_paise);
  assert.equal(o.edits, 1);
  const [seen] = await told;
  assert.equal(seen.change, `added 1× ${b.name}; ${a.name} 2 → 3`);
  assert.equal(seen.by_guest, true);
  await guestSees;
  await guestNotTold;
  let charge = await chargeOf(o.id);
  assert.equal(charge.amount_paise, o.total_paise);
  assert.equal(charge.tax_paise, Math.round((o.total_paise * Number(charge.tax_pct)) / 100));
  step('guest changes an order: total, room bill and GST follow; kitchen and front desk are told what changed');

  await refused(409, 'PATCH', `${S}/${o.id}`, kitchen.token, { status: 'preparing', edits: 0 }, /just changed/);
  await refused(409, 'PUT', `${G}/${o.id}`, guest, { items: [{ line: o.items[0].line, quantity: 1 }], edits: 0 }, /just changed/);
  step('nobody accepts or overwrites a version they have not seen');

  o = await ok('PUT', `${S}/${o.id}`, { token: kitchen.token, body: { items: [{ line: o.items[0].line, quantity: 1 }], edits: 1 } });
  assert.deepEqual([o.items.length, o.items[0].quantity, o.note], [1, 1, 'Hot']);
  o = await ok('PUT', `${S}/${o.id}`, { token: admin, body: { items: [{ line: o.items[0].line, quantity: 2 }], note: '' } });
  assert.equal(o.note, '');
  assert.ok((await ok('GET', '/api/guest/messages', { token: guest })).some((m) => m.body.startsWith(`The hotel changed your order #${o.id}`)));
  await refused(403, 'PUT', `${S}/${o.id}`, hk.token, { items: [{ id: a.id, quantity: 1 }] });
  step('the kitchen and the front desk can change it too, and the guest is told; other departments cannot');

  // Prices and sold-out dishes.
  await pool.query('UPDATE menu_items SET price_paise = price_paise + 1000, available = false WHERE id = $1', [a.id]);
  await refused(409, 'PUT', `${G}/${o.id}`, guest, { items: [{ line: o.items[0].line, quantity: 3 }] }, /not available/);
  o = await ok('PUT', `${G}/${o.id}`, { token: guest, body: { items: [{ id: a.id, quantity: 1 }] } });
  assert.equal(o.total_paise, a.price_paise);
  await pool.query('UPDATE menu_items SET price_paise = $2, available = true WHERE id = $1', [a.id, a.price_paise]);
  await refused(400, 'PUT', `${G}/${o.id}`, guest, { items: [] });
  await refused(400, 'PUT', `${G}/${o.id}`, guest, { items: [{ id: 999999999, quantity: 1 }] });
  step('a dish keeps the price it was ordered at; a sold-out dish can be reduced but not increased; empty orders are refused');

  // Accepted: closed for everybody, at every later step.
  for (const status of ['preparing', 'on_the_way', 'delivered']) {
    await ok('PATCH', `${S}/${o.id}`, { token: kitchen.token, body: { status } });
    const items = [{ line: o.items[0].line, quantity: 2 }];
    await refused(409, 'PUT', `${G}/${o.id}`, guest, { items }, /no longer be changed/);
    await refused(409, 'POST', `${G}/${o.id}/cancel`, guest, {}, /no longer be changed or cancelled/);
    for (const token of [kitchen.token, admin]) {
      await refused(409, 'PUT', `${S}/${o.id}`, token, { items }, /no longer be changed/);
      await refused(409, 'PATCH', `${S}/${o.id}`, token, { status: 'cancelled' }, /no longer be changed or cancelled/);
    }
  }
  charge = await chargeOf(o.id);
  assert.deepEqual([charge.amount_paise, charge.voided_at], [a.price_paise, null]);
  step('once accepted, neither the guest, the kitchen nor the front desk can change or cancel it');

  // Cancelled by the kitchen and by the front desk before it is accepted.
  for (const token of [kitchen.token, admin]) {
    const c = await place();
    const heard = nextEvent(kitchenS, 'order:changed', (x) => x.id === c.id && x.status === 'cancelled');
    await ok('PATCH', `${S}/${c.id}`, { token, body: { status: 'cancelled' } });
    await heard;
    assert.ok((await chargeOf(c.id)).voided_at);
    await refused(409, 'PUT', `${G}/${c.id}`, guest, { items: [{ line: c.items[0].line, quantity: 1 }] }, /was cancelled/);
    await refused(409, 'PATCH', `${S}/${c.id}`, kitchen.token, { status: 'preparing' }, /was cancelled/);
  }
  step('the kitchen and the front desk can cancel before accepting; it leaves the bill and cannot be revived');

  // Accept, change and cancel pressed at the same moment: exactly one outcome, and the bill agrees with it.
  const outcomes = { cancelled: 0, preparing: 0 };
  for (let n = 0; n < 15; n++) {
    const c = await place();
    // Each of the three gets a head start in turn, so each of them wins sometimes.
    const go = async (turn, ...request) => { await new Promise((r) => setTimeout(r, n % 3 === turn ? 0 : 4)); return call(...request); };
    const [accept, cancel, edit] = await Promise.all([
      go(0, 'PATCH', `${S}/${c.id}`, { token: kitchen.token, body: { status: 'preparing', edits: 0 } }),
      go(1, 'POST', `${G}/${c.id}/cancel`, { token: guest }),
      go(2, 'PUT', `${G}/${c.id}`, { token: guest, body: { items: [{ line: c.items[0].line, quantity: 5 }], edits: 0 } }),
    ]);
    const { rows: [end] } = await pool.query('SELECT status, total_paise, edits FROM orders WHERE id = $1', [c.id]);
    const bill1 = await chargeOf(c.id);
    assert.ok([accept, cancel, edit].every((r) => [200, 409].includes(r.status)));
    assert.equal(accept.status === 200, end.status === 'preparing');
    assert.equal(cancel.status === 200, end.status === 'cancelled');
    assert.equal(edit.status === 200, end.edits === 1);
    assert.ok(!(accept.status === 200 && edit.status === 200));
    assert.equal(bill1.amount_paise, end.total_paise);
    assert.equal(Boolean(bill1.voided_at), end.status === 'cancelled');
    outcomes[end.status]++;
    if (end.status === 'preparing') await ok('PATCH', `${S}/${c.id}`, { token: kitchen.token, body: { status: 'delivered' } });
  }
  assert.ok(outcomes.cancelled && outcomes.preparing, JSON.stringify(outcomes));
  step(`15 times accept + cancel + change at the same moment: always one clear result (${JSON.stringify(outcomes)})`);

  // ---------- 2c. On duty / off duty, and staying logged in on a phone ----------
  section('2c. Duty and phone login');
  const phoneLogin = (login, password = 'Test-pass-123') => ok('POST', '/api/auth/staff/login', { body: { email: login, password, phone: true } });
  const life = (token) => { const p = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')); return (p.exp - p.iat) / 3600; };
  const cook = await makeStaff('kitchen', '', 'phone');
  let phone = (await phoneLogin(cook.login)).token;
  assert.deepEqual([life(phone), life(cook.token)], [365 * 24, 12]);
  assert.equal((await ok('GET', '/api/staff/me', { token: phone })).duty, 'on');
  step('a phone stays logged in; a browser still logs out after 12 hours');

  for (const who of [admin, kitchen.token, maint.token, hk.token]) {
    assert.equal((await ok('PUT', '/api/staff/me/duty', { token: who, body: { duty: 'off' } })).duty, 'off');
    assert.equal((await ok('GET', '/api/staff/me', { token: who })).duty, 'off');
    await ok('PUT', '/api/staff/me/duty', { token: who, body: { duty: 'on' } });
  }
  assert.equal((await call('PUT', '/api/staff/me/duty', { token: kitchen.token, body: { duty: 'break' } })).status, 400);
  assert.equal((await call('PUT', '/api/staff/me/duty', { token: guest, body: { duty: 'off' } })).status, 403);
  step('every job can go on and off duty; it is remembered');

  assert.equal((await ok('PUT', '/api/staff/me/duty', { token: phone, body: { duty: 'off' } })).alone, false);
  const deskWarned = nextEvent(deskS, 'hk:alert', (x) => /Nobody in the kitchen is on duty/.test(x.title));
  const ownPhones = nextEvent(kitchenS, 'hk:changed', (x) => x.staffId === kitchen.id && x.duty === 'off');
  assert.equal((await ok('PUT', '/api/staff/me/duty', { token: kitchen.token, body: { duty: 'off' } })).alone, true);
  await Promise.all([deskWarned, ownPhones]);
  assert.equal((await ok('GET', '/api/staff/users', { token: admin })).find((u) => u.id === kitchen.id).duty, 'off');
  await ok('PUT', '/api/staff/me/duty', { token: kitchen.token, body: { duty: 'on' } });
  step('the last one in the kitchen goes off duty: the front desk is warned; Team shows who is off');

  const ended = async (change, text) => {
    const s = await connect(phone); sockets.push(s);
    const out = nextEvent(s, 'service:paused');
    await ok('PATCH', `/api/staff/users/${cook.id}`, { token: admin, body: change });
    await out;
    const r = await call('GET', '/api/staff/me', { token: phone });
    assert.equal(r.status, 401); assert.match(r.data.error, text);
  };
  await ended({ password: 'Other-pass-456' }, /password was changed/);
  phone = (await phoneLogin(cook.login, 'Other-pass-456')).token;
  await ended({ role: 'maintenance' }, /job was changed/);
  phone = (await phoneLogin(cook.login, 'Other-pass-456')).token;
  await ended({ active: false }, /disabled/);
  step('new password, new job or login switched off: that phone is logged out at once');

  // ---------- 3. Housekeeping ----------
  section('3. Housekeeping board');
  const roomUpdate = nextEvent(hkS, 'room:updated', (r) => r.id === room.id && r.hk_status === 'dirty');
  const clean = await ok('POST', '/api/guest/requests', { token: guest, body: { type: 'housekeeping', details: 'Clean now please' } });
  let hkRoom = await roomUpdate;
  assert.equal(hkRoom.hk_priority, true);
  assert.equal(hkRoom.hk_assigned_to, hk.id);
  step(`"Clean my room" puts room ${room.number} on top of the board, assigned to the floor-1 housekeeper`);

  hkRoom = await ok('POST', `/api/staff/housekeeping/rooms/${room.id}/status`, { token: hk.token, body: { status: 'cleaning' } });
  assert.equal(hkRoom.hk_status, 'cleaning');
  const done = nextEvent(guestS, 'request:updated', (q) => q.id === clean.id && q.status === 'done');
  hkRoom = await ok('POST', `/api/staff/housekeeping/rooms/${room.id}/status`, { token: hk.token, body: { status: 'clean' } });
  assert.equal(hkRoom.hk_status, 'ready');
  await done;
  step('housekeeper: cleaning -> clean; room ready and the guest\'s request completes automatically');

  const dnd = nextEvent(hkS, 'room:updated', (r) => r.id === room.id && r.dnd === true);
  await ok('POST', '/api/guest/room/dnd', { token: guest, body: { on: true } });
  await dnd;
  const daily1 = await ok('POST', '/api/staff/housekeeping/daily', { token: admin });
  assert.equal((await ok('GET', '/api/staff/housekeeping/rooms', { token: admin })).find((r) => r.id === room.id).hk_status, 'ready');
  await ok('POST', '/api/guest/room/dnd', { token: guest, body: { on: false } });
  await ok('POST', '/api/staff/housekeeping/daily', { token: admin });
  assert.equal((await ok('GET', '/api/staff/housekeeping/rooms', { token: admin })).find((r) => r.id === room.id).hk_status, 'dirty');
  step(`do-not-disturb shows on the board and is skipped by the daily round (${daily1.marked} other rooms marked)`);

  await ok('PUT', '/api/staff/settings', { token: admin, body: { ...originalSettings, autopilot_mode: 'always', escalate_after_minutes: 1, require_inspection: true } });
  await ok('POST', `/api/staff/housekeeping/rooms/${room.id}/status`, { token: hk.token, body: { status: 'clean' } });
  assert.equal((await ok('GET', '/api/staff/housekeeping/rooms', { token: admin })).find((r) => r.id === room.id).hk_status, 'inspect');
  await ok('POST', `/api/staff/housekeeping/rooms/${room.id}/status`, { token: admin, body: { status: 'ready' } });
  step('with inspection on: cleaned room waits for a check, front desk approves it');

  const checkoutDirty = nextEvent(hkS, 'room:updated', (r) => r.id === room.id && r.hk_status === 'dirty' && r.hk_priority);
  await ok('POST', `/api/staff/stays/${created.stayId}/checkout`, { token: admin });
  created.stayId = null;
  await checkoutDirty;
  await ok('POST', `/api/staff/housekeeping/rooms/${room.id}/status`, { token: admin, body: { status: 'ready' } });
  step('check-out sends the room to housekeeping automatically');

  console.log('\nAll feature checks passed.');
} finally {
  sockets.forEach((s) => s.close());
  if (created.stayId) await call('POST', `/api/staff/stays/${created.stayId}/checkout`, { token: admin });
  for (const staffId of created.staff) await call('PATCH', `/api/staff/users/${staffId}`, { token: admin, body: { active: false } });
  await call('PUT', '/api/staff/settings', { token: admin, body: originalSettings });
  await pool.query("DELETE FROM images WHERE octet_length(data) < 100");
  await pool.end();
}
