// The combined list request (GET /api/staff/start, GET /api/guest/start): for every role it must give exactly
// what the separate addresses give, and nothing a role may not see.
// Start the app on a practice database, then:  npm run test:start
import assert from 'node:assert/strict';
import { pool } from '../src/db/pool.js';

const API = process.env.API_URL || `http://localhost:${process.env.PORT || 4000}`;
const ADMIN = { email: process.env.SEED_ADMIN_EMAIL || 'admin@anemos.local', password: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!' };
const ok = (msg) => console.log(`  ok  ${msg}`);
async function call(method, path, token, body) {
  const res = await fetch(API + path, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const must = async (...a) => { const r = await call(...a); assert.ok(r.status < 300, `${a[0]} ${a[1]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };

const { token: admin } = await must('POST', '/api/auth/staff/login', null, ADMIN);
const stamp = Date.now().toString(36);
const people = { admin };
const made = [];
let stay;
try {
  for (const role of ['reception', 'kitchen', 'housekeeping', 'maintenance', 'hk_manager']) {
    const email = `start-${role.replace('_', '')}-${stamp}`;
    made.push((await must('POST', '/api/staff/users', admin, { name: `Start ${role}`, login: email, password: 'Practice-only-1', role })).id);
    people[role] = (await must('POST', '/api/auth/staff/login', null, { email, password: 'Practice-only-1' })).token;
  }
  const room = (await must('GET', '/api/staff/rooms', admin)).find((r) => !r.stay);
  const inn = await must('POST', `/api/staff/rooms/${room.id}/checkin`, admin, { guestName: 'Asha Start', guestLogin: `start${stamp}` });
  stay = inn.stay.id;
  const { token: guest } = await must('POST', '/api/auth/guest/login', null, { room: new URL(inn.link).searchParams.get('room'), guestId: inn.guestId, code: inn.code });
  await must('POST', '/api/guest/requests', guest, { type: 'housekeeping', details: 'Please clean' });
  await must('POST', '/api/guest/requests', guest, { type: 'maintenance', details: 'The AC is loud' });
  if (!(await must('GET', '/api/staff/dining/items', admin)).length) await must('POST', '/api/staff/dining/items/sample', admin);
  const dish = (await must('GET', '/api/guest/menu', guest)).find((m) => m.available);
  await must('POST', '/api/guest/orders', guest, { items: [{ id: dish.id, quantity: 1 }] });
  await pool.query('UPDATE requests SET escalated_at = now(), alert_level = 1, alerted_at = now() WHERE stay_id = $1', [stay]);

  const PATHS = {
    hotel: '/api/staff/hotel', conversations: '/api/staff/conversations', payments: '/api/staff/billing/payments/pending', subscription: '/api/staff/subscription',
    tasks: '/api/staff/requests?status=open', late: '/api/staff/late', orders: '/api/staff/dining/orders', rooms: '/api/staff/housekeeping/rooms', hk: '/api/staff/housekeeping/setup',
  };
  for (const [role, token] of Object.entries(people)) {
    const all = await must('GET', '/api/staff/start', token);
    for (const [name, path] of Object.entries(PATHS)) {
      const alone = await call('GET', path, token);
      if (alone.status === 403) assert.ok(!(name in all), `${role} must not get ${name}`);
      else if (name in all) assert.deepEqual(all[name], alone.data, `${role}: ${name}`);
      else assert.equal(name, 'subscription', `${role} misses ${name}`); // only the front desk shows the reminder
    }
    ok(`${role}: ${Object.keys(all).join(', ')}`);
  }
  assert.deepEqual(Object.keys(await must('GET', '/api/staff/start?lists=orders,payments,nonsense', people.kitchen)), ['orders']);
  assert.deepEqual(await must('GET', '/api/staff/start?lists=nonsense', people.kitchen), {});
  assert.equal((await call('GET', '/api/staff/start', guest)).status, 403);
  assert.equal((await call('GET', '/api/staff/start')).status, 401);
  assert.equal((await call('GET', '/api/guest/start', admin)).status, 403);
  ok('only the lists that were asked for, and only with the right login');

  const start = await must('GET', '/api/guest/start', guest);
  const info = await must('GET', '/api/guest/info', guest);
  assert.deepEqual({ ...start.info, time: 0 }, { ...info, time: 0 });
  assert.deepEqual(start.faqs, await must('GET', '/api/guest/faqs', guest));
  assert.deepEqual(start.messages, await must('GET', '/api/guest/messages?limit=50', guest));
  ok('guest: hotel info, answers and chat');
  console.log('All start request checks passed.');
} finally {
  if (stay) await call('POST', `/api/staff/stays/${stay}/checkout`, admin);
  for (const id of made) await call('PATCH', `/api/staff/users/${id}`, admin, { active: false });
  await pool.end();
}
