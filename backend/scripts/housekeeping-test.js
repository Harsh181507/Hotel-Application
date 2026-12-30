// End-to-end test of the housekeeping manager: auto and manual, giving out jobs, "can't do it", on duty,
// the 3 minute steps, several rooms at once, the check after cleaning, and the daily report.
// Start the app with ESCALATION_INTERVAL_MS=1000 (so the steps don't take 15 seconds each), then:
//   npm run test:housekeeping
// It creates temporary staff accounts and test guests, and cleans up after.
import { io } from 'socket.io-client';
import assert from 'node:assert/strict';
import { pool } from '../src/db/pool.js';

const API = process.env.API_URL || `http://localhost:${process.env.PORT || 4000}`;
const ADMIN = { email: process.env.SEED_ADMIN_EMAIL || 'admin@anemos.local', password: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!' };
const RUN = Date.now().toString(36);

async function call(method, path, token, body) {
  const res = await fetch(API + path, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}
async function ok(method, path, token, body) {
  const r = await call(method, path, token, body);
  assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
async function refused(status, method, path, token, body, text) {
  const r = await call(method, path, token, body);
  assert.equal(r.status, status, `${method} ${path} -> ${r.status} ${JSON.stringify(r.data)}`);
  if (text) assert.match(r.data.error, text);
}
// Every event each person received, so "who was rung" can be checked in both directions.
const heard = {};
const connect = (name, token) => new Promise((resolve, reject) => {
  const s = io(API, { auth: { token }, transports: ['websocket'], forceNew: true });
  heard[name] = [];
  s.onAny((event, data) => heard[name].push({ event, data }));
  s.on('connect', () => resolve(s));
  s.on('connect_error', reject);
});
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const RINGS = ['request:new', 'hk:alert', 'request:escalated'];
const rung = (name) => heard[name].filter((e) => RINGS.includes(e.event));
const clear = () => { for (const k of Object.keys(heard)) heard[k] = []; };
/** Runs the action, gives events a moment, and checks exactly who was rung. */
async function rings(names, action) {
  await wait(150); // rings from the step before
  clear();
  const result = await action();
  await wait(350);
  assert.deepEqual(Object.keys(heard).filter((n) => rung(n).length).sort(), [...names].sort(), JSON.stringify(Object.fromEntries(Object.keys(heard).map((n) => [n, rung(n).map((e) => [e.event, e.data.title ?? e.data.id])]))));
  return result;
}
const step = (name) => console.log(`  ok  ${name}`);

const admin = (await ok('POST', '/api/auth/staff/login', null, ADMIN)).token;
const settings = await ok('GET', '/api/staff/settings', admin);
const staff = []; const stays = []; const sockets = [];
const HK = '/api/staff/housekeeping';

try {
  await ok('PUT', '/api/staff/settings', admin, { autopilot_mode: 'off', escalate_after_minutes: 60, finish_after_minutes: 120, require_inspection: false, hk_show_name: true });
  const person = async (role, name, floors = '') => {
    const login = `${name.split(' ')[0].toLowerCase()}.${RUN}`;
    const user = await ok('POST', '/api/staff/users', admin, { name, login, password: `Test-${RUN}-pass`, role, floors });
    staff.push(user.id);
    const { token } = await ok('POST', '/api/auth/staff/login', null, { email: login, password: `Test-${RUN}-pass` });
    sockets.push(await connect(name.split(' ')[0].toLowerCase(), token));
    return { ...user, token };
  };
  const asha = await person('housekeeping', 'Asha Devi', '1');
  const ravi = await person('housekeeping', 'Ravi Kumar', '2');
  sockets.push(await connect('desk', admin));

  const allRooms = await ok('GET', '/api/staff/rooms', admin);
  const [room, room2] = allRooms.filter((r) => !r.stay && /^1\d\d$/.test(r.number));
  const guestIn = async (r, n) => {
    const c = await ok('POST', `/api/staff/rooms/${r.id}/checkin`, admin, { guestName: `Hk Test ${n}`, guestLogin: `hk${n}${RUN}` });
    stays.push(c.stay.id);
    const { token } = await ok('POST', '/api/auth/guest/login', null, { room: new URL(c.link).searchParams.get('room'), guestId: `hk${n}${RUN}`, code: c.code });
    sockets.push(await connect(`guest${n}`, token));
    return token;
  };
  const guest = await guestIn(room, 1);
  const guest2 = await guestIn(room2, 2);
  const ask = (type, details = '', token = guest) => ok('POST', '/api/guest/requests', token, { type, details });
  const get = async (id) => (await ok('GET', '/api/staff/requests', admin)).find((q) => q.id === id);
  const hkRoom = async (id) => (await ok('GET', `${HK}/rooms`, admin)).find((r) => r.id === id);
  const set = (id, status, token) => ok('PATCH', `/api/staff/requests/${id}`, token, { status });
  const said = async (token) => (await ok('GET', '/api/guest/messages', token)).filter((m) => m.sender === 'system').map((m) => m.body);

  console.log('\nWithout a manager: as before');
  await refused(409, 'PUT', `${HK}/mode`, admin, { mode: 'manual' }, /Add a housekeeping manager/);
  let q = await rings(['desk', 'asha', 'ravi'], () => ask('amenities', '2 towels'));
  await set(q.id, 'in_progress', ravi.token);
  await refused(409, 'PATCH', `/api/staff/requests/${q.id}`, asha.token, { status: 'in_progress' }, /Ravi Kumar already has/);
  assert.match((await said(guest)).at(-1), /^Ravi is coming\. Your extra amenities request is in progress\.$/);
  await set(q.id, 'done', ravi.token);
  step('auto rings every housekeeper; the first to accept takes it, the guest reads "Ravi is coming"');

  const manager = await person('hk_manager', 'Meena Rao');
  console.log('\nThe manager login');
  await refused(403, 'GET', '/api/staff/conversations', manager.token);
  await refused(403, 'GET', '/api/staff/rooms', manager.token);
  await refused(403, 'GET', '/api/staff/billing/payments/pending', manager.token);
  await refused(403, 'PUT', '/api/staff/settings', manager.token, { hk_show_name: false });
  await refused(403, 'GET', '/api/staff/users', manager.token);
  assert.ok((await ok('GET', '/api/staff/requests', manager.token)).every((r) => r.department === 'housekeeping'));
  await refused(403, 'PUT', `${HK}/mode`, asha.token, { mode: 'manual' });
  await refused(403, 'POST', `${HK}/assign`, asha.token, { staffId: asha.id, requestIds: [q.id] });
  step('sees housekeeping only: no chats, bills, check-in, settings or team; housekeepers cannot give out jobs');

  q = await rings(['desk', 'asha', 'ravi'], () => ask('amenities', 'soap'));
  assert.ok(heard.meena.some((e) => e.event === 'request:updated'), 'the manager sees it on the list, without a ring');
  await set(q.id, 'done', asha.token);
  assert.equal((await get(q.id)).assigned_name, 'Asha Devi', 'done without accepting still counts for them');
  step('auto: housekeepers ring, the manager only sees the list');

  console.log('\nManual');
  assert.equal((await ok('PUT', `${HK}/mode`, manager.token, { mode: 'manual' })).manual, true);
  q = await rings(['meena'], () => ask('amenities', '2 bath towels'));
  assert.ok(heard.desk.some((e) => e.event === 'request:updated' && e.data.id === q.id), 'the front desk list still updates');
  assert.ok(!(await ok('GET', '/api/staff/requests', asha.token)).some((r) => r.id === q.id));
  await refused(409, 'PATCH', `/api/staff/requests/${q.id}`, asha.token, { status: 'in_progress' }, /manager gives out/);
  step('only the manager rings; housekeepers neither see it nor can take it');

  let list = await ok('GET', `${HK}/staff?floor=1`, manager.token);
  assert.equal(list[0].id, asha.id); assert.equal(list[0].suggested, true); assert.equal(list[0].on_floor, true);
  await rings(['asha'], () => ok('POST', `${HK}/assign`, manager.token, { staffId: asha.id, requestIds: [q.id], note: 'the big ones' }));
  assert.equal(rung('asha')[0].data.assign_note, 'the big ones');
  assert.ok(!heard.guest1.length, 'the guest hears nothing until somebody accepts');
  await refused(409, 'PATCH', `/api/staff/requests/${q.id}`, ravi.token, { status: 'done' }, /Asha Devi already/);
  await set(q.id, 'in_progress', asha.token);
  assert.match((await said(guest)).at(-1), /^Asha is coming\./);
  const toGuest = heard.guest1.filter((e) => e.event === 'request:updated').at(-1).data;
  assert.ok(!('assign_note' in toGuest) && !('assigned_name' in toGuest) && !('decline_note' in toGuest), 'notes between staff stay with staff');
  step('the manager picks from a list with the best choice first; only that person rings; then the guest sees the name');

  list = await ok('GET', `${HK}/staff?floor=1`, manager.token);
  assert.equal(list[0].id, ravi.id, 'Asha is busy now, so Ravi is suggested');
  assert.equal(list.find((p) => p.id === asha.id).jobs, 1);

  await rings(['meena'], () => ok('POST', `/api/staff/requests/${q.id}/decline`, asha.token, { reason: 'I am on another floor' }));
  let now = await get(q.id);
  assert.equal(now.status, 'open'); assert.equal(now.assigned_to, null); assert.equal(now.decline_note, "Asha can't do it: I am on another floor");
  await refused(409, 'POST', `/api/staff/requests/${q.id}/decline`, asha.token, { reason: 'again' }, /not yours/);
  await rings(['ravi'], () => ok('POST', `${HK}/assign`, manager.token, { staffId: ravi.id, requestIds: [q.id] }));
  await rings(['ravi', 'asha'], () => ok('POST', `${HK}/assign`, admin, { staffId: asha.id, requestIds: [q.id] }));
  assert.match(rung('ravi')[0].data.title, /no longer yours/);
  await set(q.id, 'in_progress', asha.token); await set(q.id, 'done', asha.token);
  step('"Can\'t do it" goes back to the manager with the reason; a job can be moved; the front desk can give jobs too');

  await ok('PUT', '/api/staff/settings', admin, { hk_show_name: false });
  q = await ask('amenities', 'water');
  await ok('POST', `${HK}/assign`, manager.token, { staffId: ravi.id, requestIds: [q.id] });
  await set(q.id, 'in_progress', ravi.token);
  assert.match((await said(guest)).at(-1), /^Your extra amenities request is in progress\.$/);
  await set(q.id, 'done', ravi.token);
  await ok('PUT', '/api/staff/settings', admin, { hk_show_name: true });
  step('with the name switched off in Settings the guest does not see it');

  console.log('\nOn duty');
  await ok('PUT', `${HK}/duty`, asha.token, { duty: 'break' });
  await refused(403, 'PUT', `${HK}/duty`, asha.token, { duty: 'off', staffId: ravi.id });
  q = await ask('amenities', 'pillow');
  await refused(409, 'POST', `${HK}/assign`, manager.token, { staffId: asha.id, requestIds: [q.id] }, /on a break/);
  assert.equal((await ok('GET', `${HK}/staff?floor=1`, manager.token)).at(-1).id, asha.id);
  await ok('PUT', `${HK}/duty`, manager.token, { duty: 'on', staffId: asha.id });
  await ok('POST', `${HK}/assign`, manager.token, { staffId: asha.id, requestIds: [q.id] });
  await rings(['meena'], () => ok('PUT', `${HK}/duty`, asha.token, { duty: 'off' }));
  now = await get(q.id);
  assert.equal(now.assigned_to, null); assert.match(now.decline_note, /Asha went off duty/);
  step('somebody on a break cannot be chosen; going off duty gives unstarted jobs back');

  console.log('\nThe 3 minute steps');
  const later = (id) => pool.query("UPDATE requests SET step_at = now() - interval '4 minutes' WHERE id = $1", [id]);
  await rings([], () => wait(1500));
  await rings(['meena', 'ravi'], async () => { await later(q.id); await wait(2500); });
  assert.equal((await get(q.id)).assigned_to, ravi.id);
  assert.equal(rung('ravi').length, 1); assert.match(rung('meena')[0].data.title, /given to Ravi Kumar/);
  step('nobody chosen for 3 minutes: the app gives it to the best free person on duty and tells the manager');

  await rings(['meena', 'ravi'], async () => { await later(q.id); await wait(2500); });
  assert.equal(rung('meena')[0].event, 'request:escalated'); assert.equal(rung('meena')[0].data.why, 'Ravi Kumar has not accepted it');
  assert.ok((await ok('GET', '/api/staff/late', manager.token)).some((x) => x.id === q.id));
  assert.ok(!(await ok('GET', '/api/staff/late', admin)).some((x) => x.id === q.id), 'not yet on the front desk\'s red bar');
  assert.ok((await ok('GET', '/api/staff/requests?status=late', manager.token)).some((x) => x.id === q.id));
  await rings(['desk', 'meena', 'ravi'], async () => { await pool.query("UPDATE requests SET updated_at = now() - interval '61 minutes' WHERE id = $1", [q.id]); await wait(2500); });
  assert.ok((await ok('GET', '/api/staff/late', admin)).some((x) => x.id === q.id && x.why === 'Ravi Kumar has not accepted it'));
  step('not accepted for 3 minutes: red alert for the manager; after the hotel\'s limit also the front desk');
  await ok('POST', `${HK}/assign`, manager.token, { staffId: ravi.id, requestIds: [q.id] });
  await ok('POST', `/api/staff/requests/${q.id}/decline`, ravi.token, { reason: 'Busy' });
  await rings(['meena'], async () => { await later(q.id); await wait(2500); });
  assert.match(rung('meena')[0].data.why, /No housekeeper is on duty/);
  await set(q.id, 'cancelled', manager.token);
  await ok('PUT', `${HK}/duty`, asha.token, { duty: 'on' });
  step('nobody left to give it to: the manager is told once');

  console.log('\nRooms');
  let clean = await rings(['meena'], () => ask('housekeeping', 'Please clean now'));
  assert.equal((await hkRoom(room.id)).hk_assigned_to, null);
  await refused(409, 'POST', `${HK}/rooms/${room.id}/status`, asha.token, { status: 'cleaning' }, /manager gives out/);
  await rings(['asha'], () => ok('POST', `${HK}/assign`, manager.token, { staffId: asha.id, roomIds: [room.id] }));
  assert.equal(rung('asha').length, 1, 'a guest request and its room are one job: one ring');
  assert.equal((await get(clean.id)).assigned_to, asha.id);
  await ok('POST', `${HK}/rooms/${room.id}/status`, asha.token, { status: 'cleaning' });
  assert.equal((await get(clean.id)).status, 'in_progress', 'starting the room accepts the request');
  await rings(['meena'], () => ok('POST', `${HK}/rooms/${room.id}/status`, asha.token, { status: 'clean' }));
  assert.equal((await hkRoom(room.id)).hk_status, 'inspect'); assert.equal((await get(clean.id)).status, 'done');
  await refused(403, 'POST', `${HK}/rooms/${room.id}/status`, asha.token, { status: 'ready' });
  await rings(['asha'], () => ok('POST', `${HK}/rooms/${room.id}/status`, manager.token, { status: 'dirty', note: 'Mirror is not clean' }));
  now = await hkRoom(room.id);
  assert.equal(now.hk_status, 'dirty'); assert.equal(now.hk_note, 'Mirror is not clean'); assert.equal(now.hk_assigned_to, asha.id);
  await ok('POST', `${HK}/rooms/${room.id}/status`, asha.token, { status: 'cleaning' });
  await ok('POST', `${HK}/rooms/${room.id}/status`, asha.token, { status: 'clean' });
  await ok('POST', `${HK}/rooms/${room.id}/status`, manager.token, { status: 'ready' });
  assert.equal((await hkRoom(room.id)).hk_status, 'ready');
  step('manager gives the room, housekeeper cleans, manager checks: sent back with a note, then ready');

  const free = allRooms.filter((r) => ![room.id, room2.id].includes(r.id) && !r.stay).slice(0, 4);
  const many = await rings(['ravi'], () => ok('POST', `${HK}/assign`, manager.token, { staffId: ravi.id, roomIds: free.map((r) => r.id), note: 'Start at the top' }));
  assert.equal(many.rooms, free.length); assert.equal(rung('ravi').length, 1);
  assert.equal(rung('ravi')[0].data.title, `${free.length} rooms for you`);
  await rings(['meena'], () => ok('POST', `${HK}/rooms/${free[0].id}/decline`, ravi.token, { reason: 'Room is locked' }));
  now = await hkRoom(free[0].id);
  assert.equal(now.hk_assigned_to, null); assert.equal(now.hk_decline_note, "Ravi can't do it: Room is locked");
  step('several rooms at once: one ring; one room can be handed back');

  clean = await ask('housekeeping', '', guest2);
  await ok('POST', `${HK}/assign`, manager.token, { staffId: ravi.id, requestIds: [clean.id] });
  assert.equal((await hkRoom(room2.id)).hk_assigned_to, ravi.id, 'the room goes with the request');
  await rings(['meena'], () => ok('POST', `${HK}/rooms/${room2.id}/decline`, ravi.token, { reason: 'Guest is sleeping' }));
  assert.equal((await get(clean.id)).assigned_to, null, 'and back again');

  console.log('\nBack to auto');
  await rings(['desk', 'asha'], () => ok('PUT', `${HK}/mode`, manager.token, { mode: 'auto' }));
  assert.ok((await hkRoom(free[0].id)).hk_assigned_to, 'rooms nobody had are given out');
  await set(clean.id, 'in_progress', asha.token);
  assert.equal((await hkRoom(room2.id)).hk_assigned_to, asha.id);
  await ok('POST', `/api/staff/requests/${clean.id}/decline`, asha.token, { reason: 'Shift is over' });
  assert.equal((await get(clean.id)).status, 'open');
  await set(clean.id, 'in_progress', ravi.token); await set(clean.id, 'done', ravi.token);
  assert.equal((await hkRoom(room2.id)).hk_status, 'ready', 'auto without inspection: ready straight away');
  step('waiting jobs go out at once; accept, hand back and finish work in auto');

  await ok('PUT', `${HK}/duty`, ravi.token, { duty: 'off' });
  q = await rings(['desk', 'asha'], () => ask('amenities', 'tea'));
  await set(q.id, 'done', asha.token);
  step('auto does not ring somebody who is off duty');

  await ok('PUT', `${HK}/mode`, admin, { mode: 'manual' });
  q = await ask('amenities', 'last one');
  await rings(['desk', 'asha'], () => ok('PATCH', `/api/staff/users/${manager.id}`, admin, { active: false }));
  assert.equal((await ok('GET', `${HK}/setup`, admin)).manual, false);
  await set(q.id, 'in_progress', asha.token);
  await rings(['desk'], () => ok('PATCH', `/api/staff/users/${asha.id}`, admin, { active: false }));
  assert.equal((await get(q.id)).assigned_to, null);
  step('the last manager leaves: back to auto by itself; a housekeeper who leaves hands everything back');

  console.log('\nReport and history');
  const report = await ok('GET', `${HK}/report`, admin);
  const line = (p) => report.find((r) => r.id === p.id);
  assert.ok(line(asha).rooms === 2 && line(asha).requests === 3, JSON.stringify(report));
  assert.equal(line(ravi).rooms, 1); assert.equal(typeof line(asha).room_minutes, 'number');
  assert.equal((await ok('GET', `${HK}/report?day=${new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10)}`, admin)).every((r) => r.rooms + r.requests === 0), true);
  await refused(403, 'GET', `${HK}/report`, ravi.token);
  const lines = await ok('GET', `/api/staff/history/stay-${stays[0]}`, admin);
  assert.ok(lines.some((l) => l.action === 'Given to Asha Devi' && l.who === 'Meena Rao'), JSON.stringify(lines.slice(0, 6)));
  assert.ok(lines.some((l) => l.action === 'Given to Ravi Kumar by the app'));
  step('jobs and average time per housekeeper; History shows who gave what to whom');
  console.log('\nAll housekeeping checks passed.');
} finally {
  sockets.forEach((s) => s.close());
  for (const id of stays) await call('POST', `/api/staff/stays/${id}/checkout`, admin);
  for (const id of staff) await call('PATCH', `/api/staff/users/${id}`, admin, { active: false });
  await call('PUT', '/api/staff/settings', admin, settings);
  await pool.query("UPDATE hotels SET hk_mode = 'auto'");
  for (const r of await ok('GET', `${HK}/rooms`, admin)) if (r.hk_status !== 'ready') await call('POST', `${HK}/rooms/${r.id}/status`, admin, { status: 'ready' });
  await pool.end();
}
