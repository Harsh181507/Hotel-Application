// After checkout: every guest gets the thank-you page with the hotel's Google review link,
// on the open app at once, or later when their phone was off. The desk gets the link for a QR code.
// Start the app with OWNER_PASSWORD set, then:
//   OWNER_PASSWORD=... npm run test:feedback
// Creates a temporary hotel "Feedback Test <time>".
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';
import { pool } from '../src/db/pool.js';

const API = process.env.API_URL || `http://localhost:${process.env.PORT || 4000}`;
const ok = (msg) => console.log(`  ok  ${msg}`);

async function call(method, path, { token, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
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
const waitFor = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
  return true;
};

// ---- a fresh hotel with two guests ----
const owner = (await must(call('POST', '/api/owner/login', { body: { password: process.env.OWNER_PASSWORD } }))).token;
const stamp = Date.now();
const login = `fb${stamp}`;
await must(call('POST', '/api/owner/hotels', { token: owner, body: { name: `Feedback Test ${stamp}`, adminLogin: login, adminPassword: 'FbTest12345!', paidUntil: '2030-12-31' } }));
const staff = (await must(call('POST', '/api/auth/staff/login', { body: { email: login, password: 'FbTest12345!' } }))).token;
const roomA = await must(call('POST', '/api/staff/rooms', { token: staff, body: { number: '201' } }));
const roomB = await must(call('POST', '/api/staff/rooms', { token: staff, body: { number: '202' } }));

async function checkIn(room, name, guestLogin) {
  const c = await must(call('POST', `/api/staff/rooms/${room.id}/checkin`, { token: staff, body: { guestName: name, guestLogin } }));
  const qr = new URL(c.link).searchParams.get('room');
  const g = await must(call('POST', '/api/auth/guest/login', { body: { room: qr, guestId: guestLogin, code: c.code } }));
  return { stayId: c.stay.id, token: g.token, qr };
}
const happy = await checkIn(roomA, 'Asha Fictional', `asha${stamp % 10000}`);
const unhappy = await checkIn(roomB, 'Ravi Sample', `ravi${stamp % 10000}`);

// Review link: only https links are accepted.
await must(call('PUT', '/api/staff/settings', { token: staff, body: { review_url: 'http://example.com/review' } }), 400);
await must(call('PUT', '/api/staff/settings', { token: staff, body: { review_url: 'https://example.com/review/fictional-hotel' } }));
ok('review link must start with https://');

// ---- the guest's app is open at checkout ----
const ended = async (session) => (await must(call('POST', '/api/feedback/ended', { body: { session } }))).feedback;
assert.equal(await ended(happy.token), null, 'still staying: nothing to show');
const guestSocket = await connect(happy.token);
let event = null;
guestSocket.on('session:ended', (e) => { event = e; });
const out = await must(call('POST', `/api/staff/stays/${happy.stayId}/checkout`, { token: staff }));
const page = out.feedbackPath.split('/').pop();
assert.equal(out.reviewUrl, 'https://example.com/review/fictional-hotel');
assert.ok(await waitFor(() => event), 'guest app was told about checkout');
assert.deepEqual([event.reason, event.feedback], ['checked_out', page]);
await must(call('GET', '/api/guest/room', { token: happy.token }), 401);
ok('checkout: the guest app is sent to the thank-you page, the desk gets the Google link, the login stops');

assert.deepEqual(await must(call('GET', `/api/feedback/${page}`)), {
  hotelName: `Feedback Test ${stamp}`, guestName: 'Asha', reviewUrl: 'https://example.com/review/fictional-hotel',
});
await must(call('GET', '/api/feedback/not-a-real-token-1234567890'), 404);
await must(call('GET', '/api/feedback/bad'), 404);
await must(call('GET', '/api/staff/feedback', { token: staff }), 404);
ok('the page opens without a login and shows only the hotel, first name and link');

// ---- the phone was off at checkout ----
assert.equal(await ended(happy.token), page);
assert.equal(await ended('not-a-login'), null);
assert.equal(await ended(staff), null);
const code = await must(call('POST', `/api/staff/stays/${unhappy.stayId}/new-code`, { token: staff }));
assert.equal(await ended(unhappy.token), null, 'a new code is not a checkout');
const fresh = (await must(call('POST', '/api/auth/guest/login', { body: { room: unhappy.qr, guestId: code.guestId, code: code.code } }))).token;
await must(call('PUT', '/api/staff/settings', { token: staff, body: { review_url: '' } }));
const plain = await must(call('POST', `/api/staff/stays/${unhappy.stayId}/checkout`, { token: staff }));
assert.equal(plain.reviewUrl, null);
assert.equal(await ended(unhappy.token), null, 'a login from before the new code shows nothing');
assert.equal((await must(call('GET', `/api/feedback/${await ended(fresh)}`))).reviewUrl, null);
ok('a phone that was off finds the page later; no Google link saved: only a thank you');

await must(call('PUT', '/api/staff/settings', { token: staff, body: { review_url: 'https://example.com/review/fictional-hotel' } }));
await pool.query(`UPDATE feedback SET created_at = now() - interval '15 days' WHERE token = $1`, [page]);
assert.equal(await ended(happy.token), null);
assert.equal((await must(call('GET', `/api/feedback/${page}`))).reviewUrl, null);
ok('after 14 days nobody is asked any more');

guestSocket.close();
await pool.end();
console.log('All checkout and Google rating checks passed.');
