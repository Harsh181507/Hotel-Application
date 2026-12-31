// Background jobs without constant checking: the server must leave the database alone while nothing happens,
// and still be on time for late work and for the end of a subscription. Uses the real timings (about 1 minute).
// Only for a practice database (npm run db:seed): it starts its own server and moves times in the database.
// No other server may use that database meanwhile: each alert is sent once, by the server that finds it first.
//   OWNER_PASSWORD=... npm run test:wake
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { io } from 'socket.io-client';
import { pool } from '../src/db/pool.js';

const PORT = Number(process.env.WAKE_PORT || 4977);
const API = `http://localhost:${PORT}`;
const ADMIN = { email: process.env.SEED_ADMIN_EMAIL || 'admin@anemos.local', password: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!' };
const ok = (msg) => console.log(`  ok  ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The server reaches the database through this pipe, which counts what it asks.
const db = new URL(process.env.DATABASE_URL);
let asked = 0;
const pipe = net.createServer((a) => {
  const b = net.connect(Number(db.port || 5432), db.hostname);
  a.on('data', (d) => { asked++; b.write(d); });
  b.on('data', (d) => a.write(d));
  for (const [x, y] of [[a, b], [b, a]]) { x.on('error', () => y.destroy()); x.on('close', () => y.destroy()); }
});
await new Promise((r) => pipe.listen(0, '127.0.0.1', r));
const through = new URL(db);
through.hostname = '127.0.0.1';
through.port = pipe.address().port;
const env = { ...process.env, DATABASE_URL: through.href, PORT: String(PORT), REDIS_URL: '', GOOGLE_SHEET_ID: '' };
for (const k of ['ESCALATION_INTERVAL_MS', 'RETENTION_CHECK_MS', 'SUBSCRIPTION_CHECK_MS', 'CLEANUP_MS']) delete env[k];
const server = spawn(process.execPath, ['src/server.js'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
let errors = '';
server.stderr.on('data', (d) => { errors += d; });
process.on('exit', () => server.kill());

async function call(method, path, token, body) {
  const res = await fetch(API + path, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  assert.ok(res.ok, `${method} ${path} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}
const connect = (token) => new Promise((resolve, reject) => {
  const s = io(API, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
  s.on('connect', () => resolve(s));
  s.on('connect_error', reject);
});
/** Resolves with the seconds until the event came. */
const timed = (socket, event, test, ms) => new Promise((resolve, reject) => {
  const start = Date.now();
  const t = setTimeout(() => reject(new Error(`no ${event} in ${ms} ms`)), ms);
  const on = (d) => { if (test(d)) { clearTimeout(t); socket.off(event, on); resolve((Date.now() - start) / 1000); } };
  socket.on(event, on);
});
const quiet = async (ms) => { const before = asked; await sleep(ms); return asked - before; };
const onTime = (s, due, what) => assert.ok(s >= due - 1.5 && s <= due + 3, `${what}: came after ${s} s, expected ${due} s`);

for (let i = 0; ; i++) {
  try { await fetch(`${API}/health`); break; } catch { assert.ok(i < 60, 'server did not start'); await sleep(250); }
}
const { token: admin } = await call('POST', '/api/auth/staff/login', null, ADMIN);
const { rows: [{ hotel_id: hotelId }] } = await pool.query('SELECT hotel_id FROM staff WHERE lower(email) = lower($1)', [ADMIN.email]);
const settings = (body) => call('PUT', '/api/staff/settings', admin, body);
await settings({ escalate_after_minutes: 1, finish_after_minutes: 30 });
const room = (await call('GET', '/api/staff/rooms', admin)).find((r) => !r.stay);
const inn = await call('POST', `/api/staff/rooms/${room.id}/checkin`, admin, { guestName: 'Asha Test', guestLogin: `wake${Date.now().toString(36)}` });
const { token: guest } = await call('POST', '/api/auth/guest/login', null, { room: new URL(inn.link).searchParams.get('room'), guestId: inn.guestId, code: inn.code });
const desk = await connect(admin);
const back = (id, set) => pool.query(`UPDATE requests SET ${set} WHERE id = $1`, [id]);

// ---- late work ----
const q = await call('POST', '/api/guest/requests', guest, { type: 'maintenance', details: 'AC' });
const mine = (level) => (e) => e.id === q.id && e.alert_level === level;
await back(q.id, "updated_at = now() - interval '35 seconds'");
await settings({ finish_after_minutes: 31 }); // any change makes the server work out the next time
onTime(await timed(desk, 'request:escalated', mine(1), 40_000), 25, 'late');
ok('nobody accepts a request: the red alert comes at the right second');

// ---- urgent, and housekeeping's 3 minute step at the same time ----
const hk = await call('POST', '/api/staff/users', admin, { name: 'Ravi', login: `ravi${Date.now().toString(36)}`, password: 'Practice-only-1', role: 'housekeeping' });
const towels = await call('POST', '/api/guest/requests', guest, { type: 'amenities', details: 'Towels' });
await settings({ escalate_after_minutes: 10 });
await back(q.id, "updated_at = now() - interval '19 minutes 30 seconds', alerted_at = now() - interval '1 minute'");
await back(towels.id, `assigned_to = ${Number(hk.id)}, step_at = now() - interval '2 minutes 42 seconds'`);
const waiting = [timed(desk, 'request:escalated', mine(2), 45_000)];
let step = null;
const ravi = await call('POST', '/api/auth/staff/login', null, { email: hk.email ?? hk.login, password: 'Practice-only-1' }).then((r) => connect(r.token));
waiting.push(timed(ravi, 'request:escalated', (e) => e.id === towels.id, 35_000));
await settings({ finish_after_minutes: 32 });
[, step] = [await waiting[0].then((s) => onTime(s, 30, 'urgent')), await waiting[1]];
onTime(step, 18, 'housekeeping step');
ok('urgent after twice the time, and the 3 minute housekeeping step: both on time');

// ---- nothing to do = no database ----
await back(q.id, "updated_at = now() - interval '25 hours', alerted_at = now() - interval '2 hours'"); // too old to ping
await call('PATCH', `/api/staff/requests/${towels.id}`, admin, { status: 'done' });
await sleep(17_000); // the last runs after these changes
let n = await quiet(20_000);
assert.ok(n <= 6, `the idle server asked the database ${n} times in 20 seconds`);
ok(`20 quiet seconds with screens open: ${n} questions to the database`);
await call('GET', '/health');
n = await (async () => { const b = asked; for (let i = 0; i < 10; i++) await call('GET', '/health'); return asked - b; })();
assert.equal(n, 0);
ok('health checks do not ask the database every time');

// ---- photos ----
const { rows: [img] } = await pool.query("INSERT INTO images (hotel_id, mime, data) VALUES ($1, 'image/png', '\\x0102') RETURNING id", [hotelId]);
const photo = async () => Buffer.from(await (await fetch(`${API}/api/images/${img.id}`)).arrayBuffer()).toString('hex');
assert.equal(await photo(), '0102');
const before = asked;
assert.equal(await photo(), '0102');
assert.equal(asked, before);
assert.equal((await fetch(`${API}/api/images/999999`)).status, 404);
ok('a photo is read from the database once');

// ---- the end of a subscription ----
const { token: owner } = await call('POST', '/api/owner/login', null, { password: process.env.OWNER_PASSWORD });
// A made-up time zone in which midnight is 12 seconds away; today is the last day that still works.
const now = new Date();
let east = 86_400 - 12 - (now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 + now.getUTCSeconds());
if (east > 43_200) east -= 86_400;
const hms = [3600, 60, 1].map((u, i) => String(Math.floor(Math.abs(east) / u) % (i ? 60 : 24)).padStart(2, '0')).join(':');
await pool.query('UPDATE hotels SET timezone = $2 WHERE id = $1', [hotelId, `<T>${east > 0 ? '-' : '+'}${hms}`]); // written west-positive
const { rows: [{ last }] } = await pool.query(`SELECT ((now() AT TIME ZONE timezone)::date - ${Number(process.env.SUBSCRIPTION_GRACE_DAYS || 3)})::text AS last FROM hotels WHERE id = $1`, [hotelId]);
const cut = new Promise((r) => { const t = Date.now(); desk.on('disconnect', () => r((Date.now() - t) / 1000)); });
await call('PATCH', `/api/owner/hotels/${hotelId}`, owner, { paidUntil: last });
onTime(await Promise.race([cut, sleep(25_000).then(() => 99)]), 12, 'end of the subscription');
ok('an ended subscription closes the open screens at midnight');
await pool.query("UPDATE hotels SET timezone = 'Asia/Kolkata' WHERE id = $1", [hotelId]);
await call('PATCH', `/api/owner/hotels/${hotelId}`, owner, { paidUntil: null });
const again = await connect(admin);
const paused = new Promise((r) => { again.on('disconnect', () => r(true)); });
await call('PATCH', `/api/owner/hotels/${hotelId}`, owner, { suspended: true });
assert.ok(await Promise.race([paused, sleep(5_000)]), 'a paused hotel keeps its live screens');
await call('PATCH', `/api/owner/hotels/${hotelId}`, owner, { suspended: false });
ok('pausing a hotel closes them within seconds');

assert.equal(errors, '');
console.log('All background job checks passed.');
process.exit(0);
