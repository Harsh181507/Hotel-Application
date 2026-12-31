// Are the requests of each hotel counted, all of them, and for the right hotel?
// Starts its own server on USAGE_PORT (default 4982). Creates a hotel "Usage Test <time>".
//   OWNER_PASSWORD=... npm run test:usage
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { io } from 'socket.io-client';
import { pool, query } from '../src/db/pool.js';
import { countRequest, saveCounts } from '../src/lib/usage.js';

const PORT = process.env.USAGE_PORT || 4982;
const API = `http://localhost:${PORT}`;
const ok = (msg) => console.log(`  ok  ${msg}`);

let server;
async function start() {
  // Windows cannot send SIGTERM to a program, so a message stands in for it.
  const code = "process.on('message', () => process.emit('SIGTERM', 'SIGTERM')); await import('./src/server.js');";
  server = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, PORT }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  for (let i = 0; i < 60; i++) {
    if ((await fetch(`${API}/health`).catch(() => null))?.ok) return;
    await sleep(200);
  }
  throw new Error('the server did not start');
}
const stop = () => new Promise((done) => { server.on('exit', done); server.send('stop'); });

async function call(method, path, { token, body, from = '10.0.0.1' } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `${from}, 10.9.9.9`, ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* a page or a photo */ }
  return { status: res.status, data };
}

try {
  await start();
  const { data: { token: owner } } = await call('POST', '/api/owner/login', { body: { password: process.env.OWNER_PASSWORD } });
  assert.ok(owner, 'set OWNER_PASSWORD');
  const hotels = async () => { await sleep(80); return (await call('GET', '/api/owner/hotels', { token: owner })).data.hotels; };
  const count = async (id) => (await hotels()).find((h) => h.id === id).usage.now.requests;
  const makeHotel = async (n) => {
    const login = `usage${n}.${Date.now()}@test.local`;
    const password = 'Usage-test-1';
    const h = (await call('POST', '/api/owner/hotels', { token: owner, body: { name: `Usage Test ${Date.now()}`, adminLogin: login, adminPassword: password, paidUntil: null } })).data;
    return { id: h.id, login, password };
  };
  const a = await makeHotel(1);
  const b = await makeHotel(2);
  assert.equal(await count(a.id), 0);
  const u = (await hotels()).find((h) => h.id === a.id).usage;
  assert.deepEqual(Object.keys(u), ['now', 'last', 'rooms']);
  assert.ok(u.last.month < u.now.month && u.last.requests === 0);
  ok('a new hotel starts at 0; looking at the owner page is not counted');

  let sent = 0;
  const hit = async (status, ...args) => { sent++; const r = await call(...args); assert.equal(r.status, status, `${args[0]} ${args[1]} ${JSON.stringify(r.data)}`); return r.data; };
  const admin = (await hit(200, 'POST', '/api/auth/staff/login', { body: { email: a.login, password: a.password } })).token;
  await hit(401, 'POST', '/api/auth/staff/login', { body: { email: a.login, password: 'wrong' } });
  await hit(200, 'GET', '/api/staff/settings', { token: admin });
  const room = await hit(201, 'POST', '/api/staff/rooms', { token: admin, body: { number: '1' } });
  await hit(400, 'POST', '/api/staff/rooms', { token: admin, body: {} });
  assert.equal(await count(a.id), sent);
  ok("the hotel's own admin is counted, also logging in, a wrong password and a refused request");

  const inn = await hit(201, 'POST', `/api/staff/rooms/${room.id}/checkin`, { token: admin, body: { guestName: 'Neel Sample', guestLogin: 'neel1' } });
  const link = new URL(inn.link);
  const qr = link.searchParams.get('room');
  await hit(200, 'GET', `/api/auth/room/${qr}`);
  await hit(401, 'POST', '/api/auth/guest/login', { body: { room: qr, guestId: 'neel1', code: '000000' } });
  const guest = (await hit(200, 'POST', '/api/auth/guest/login', { body: { room: qr, guestId: 'neel1', code: inn.code } })).token;
  await hit(200, 'GET', '/api/guest/start', { token: guest });
  assert.equal(await count(a.id), sent);
  ok('guests are counted, from the QR code on');

  const socket = io(API, { auth: { token: guest }, transports: ['websocket'], forceNew: true, reconnection: false });
  await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject); });
  sent++;
  assert.equal(await count(a.id), sent);
  socket.close();
  const { rows: [img] } = await query("INSERT INTO images (hotel_id, mime, data) VALUES ($1, 'image/png', $2) RETURNING id", [a.id, Buffer.from('x')]);
  await hit(200, 'GET', `/api/images/${img.id}`);
  await hit(200, 'GET', `/api/images/${img.id}`);
  assert.equal(await count(a.id), sent);
  ok('live connections and menu photos are counted, also photos that come from memory');

  // A page and its files do not name the hotel: they are added with the next request of the same phone.
  for (let i = 0; i < 3; i++) await call('GET', `/assets/file${i}.js`, { from: '10.0.0.7' });
  await call('GET', '/assets/other.js', { from: '10.0.0.8' });
  assert.equal(await count(a.id), sent);
  await call('GET', '/api/guest/start', { token: guest, from: '10.0.0.7' });
  sent += 4;
  assert.equal(await count(a.id), sent);
  await call('GET', '/api/guest/start', { token: guest, from: '10.0.0.7' });
  sent += 1;
  assert.equal(await count(a.id), sent);
  ok('page files are counted for the hotel that the same phone opens, once');

  await call('GET', '/api/staff/settings', { from: '10.0.0.20' });
  await call('GET', '/health', { from: '10.0.0.7' });
  await call('GET', '/api/auth/room/nothing', { from: '10.0.0.21' });
  assert.equal(await count(a.id), sent);
  assert.equal(await count(b.id), 0);
  ok('strangers and health checks are not counted, and the other hotel stays at 0');

  const N = 300;
  await Promise.all(Array.from({ length: N }, () => call('GET', '/api/staff/settings', { token: admin })));
  sent += N;
  assert.equal(await count(a.id), sent);
  ok(`${N} requests at the same time: none lost`);

  for (let i = 0; i < 5; i++) await hit(200, 'GET', '/api/staff/settings', { token: admin });
  await sleep(80);
  await stop();
  const saved = async (id) => Number((await query('SELECT coalesce(sum(requests), 0) AS n FROM request_counts WHERE hotel_id = $1', [id])).rows[0].n);
  assert.equal(await saved(a.id), sent);
  await start();
  assert.equal(await count(a.id), sent);
  ok('nothing is lost when the server restarts');

  // A database fault: the counts wait and are saved later. A deleted hotel does not stop the others.
  countRequest(a.id, 2);
  countRequest(2_000_000_000, 1);
  await query('ALTER TABLE request_counts RENAME TO request_counts_away');
  try { await assert.rejects(saveCounts()); } finally { await query('ALTER TABLE request_counts_away RENAME TO request_counts'); }
  countRequest(a.id);
  await saveCounts();
  assert.equal(await saved(a.id), sent + 3);
  ok('counts survive a database fault');

  await query('UPDATE hotels SET suspended = TRUE WHERE id = ANY($1)', [[a.id, b.id]]);
  console.log('\nAll request count checks passed.');
} finally {
  server?.kill();
  await pool.end();
}
