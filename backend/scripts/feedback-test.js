// Guest feedback end to end: checkout creates a form, the guest's open app is
// told where it is, one answer per stay, happy guests get the review link,
// unhappy ones alert the front desk, and the desk sees the summary.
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
  return { stayId: c.stay.id, token: g.token };
}
const happy = await checkIn(roomA, 'Asha Fictional', `asha${stamp % 10000}`);
const unhappy = await checkIn(roomB, 'Ravi Sample', `ravi${stamp % 10000}`);

// Review link: only https links are accepted.
await must(call('PUT', '/api/staff/settings', { token: staff, body: { review_url: 'http://example.com/review' } }), 400);
await must(call('PUT', '/api/staff/settings', { token: staff, body: { review_url: 'https://example.com/review/fictional-hotel' } }));
ok('review link must start with https://');

// ---- checkout tells the open guest app where the form is ----
const deskSocket = await connect(staff);
const deskEvents = [];
deskSocket.on('feedback:new', (f) => deskEvents.push(f));
const guestSocket = await connect(happy.token);
let ended = null;
guestSocket.on('session:ended', (e) => { ended = e; });

const out = await must(call('POST', `/api/staff/stays/${happy.stayId}/checkout`, { token: staff }));
assert.match(out.feedbackPath, /^\/feedback\/[\w-]{20,40}$/);
const tokenA = out.feedbackPath.split('/').pop();
assert.ok(await waitFor(() => ended), 'guest app was told about checkout');
assert.equal(ended.reason, 'checked_out');
assert.equal(ended.feedback, tokenA);
ok('checkout returns the feedback link and sends it to the guest app');
await must(call('GET', '/api/guest/room', { token: happy.token }), 401);
ok('guest login stops working after checkout');

// ---- the public form ----
let form = await must(call('GET', `/api/feedback/${tokenA}`));
assert.equal(form.guestName, 'Asha');
assert.equal(form.hotelName, `Feedback Test ${stamp}`);
assert.equal(form.submitted, false);
assert.equal(form.reviewUrl, null, 'review link is not shown before answering');
await must(call('GET', '/api/feedback/not-a-real-token-1234567890'), 404);
await must(call('GET', '/api/feedback/bad'), 404);
await must(call('POST', `/api/feedback/${tokenA}`, { body: { rating: 6 } }), 400);
await must(call('POST', `/api/feedback/${tokenA}`, { body: { rating: 0 } }), 400);
ok('form opens without a login; bad links and ratings are refused');

form = await must(call('POST', `/api/feedback/${tokenA}`, { body: { rating: 5, comment: 'Lovely staff and breakfast.' } }));
assert.equal(form.submitted, true);
assert.equal(form.reviewUrl, 'https://example.com/review/fictional-hotel');
await must(call('POST', `/api/feedback/${tokenA}`, { body: { rating: 1 } }), 409);
assert.equal((await must(call('GET', `/api/feedback/${tokenA}`))).rating, 5, 'first answer kept');
ok('5 stars: guest is offered the review link; a second answer is refused');

// ---- unhappy guest: private, desk alerted ----
const tokenB = (await must(call('POST', `/api/staff/stays/${unhappy.stayId}/checkout`, { token: staff }))).feedbackPath.split('/').pop();
assert.notEqual(tokenA, tokenB);
form = await must(call('POST', `/api/feedback/${tokenB}`, { body: { rating: 2, comment: 'AC was noisy all night.' } }));
assert.equal(form.reviewUrl, null, 'unhappy guests are not sent to the public review page');
assert.ok(await waitFor(() => deskEvents.length >= 2), 'front desk got both answers live');
const low = deskEvents.find((e) => e.rating === 2);
assert.equal(low.happy, false);
assert.equal(low.roomNumber, '202');
assert.equal(low.comment, 'AC was noisy all night.');
assert.equal(deskEvents.find((e) => e.rating === 5).happy, true);
ok('2 stars: no review link, front desk alerted live with the comment');

// Answers race: only one of two simultaneous answers wins.
const third = await checkIn(roomA, 'Meera Example', `meera${stamp % 10000}`);
const tokenC = (await must(call('POST', `/api/staff/stays/${third.stayId}/checkout`, { token: staff }))).feedbackPath.split('/').pop();
const race = await Promise.all([4, 3].map((rating) => call('POST', `/api/feedback/${tokenC}`, { body: { rating } })));
assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
ok('two answers at once: exactly one is saved');

// ---- the desk's Feedback page ----
const fourth = await checkIn(roomB, 'Kiran Placeholder', `kiran${stamp % 10000}`);
await must(call('POST', `/api/staff/stays/${fourth.stayId}/checkout`, { token: staff }));
const page = await must(call('GET', '/api/staff/feedback?days=30', { token: staff }));
assert.equal(page.sent, 4);
assert.equal(page.answered, 3);
assert.equal(page.happy + page.unhappy, 3);
assert.equal(page.items.length, 4);
const waiting = page.items.find((f) => !f.submitted_at);
assert.equal(waiting.guest_name, 'Kiran Placeholder');
assert.ok(waiting.token, 'desk can copy the link for guests who have not answered');
ok(`desk summary: ${page.answered} of ${page.sent} answered, average ${page.average}`);

// Expired links are refused (backdate one form by 15 days).
await pool.query(`UPDATE feedback SET created_at = now() - interval '15 days' WHERE token = $1`, [waiting.token]);
assert.equal((await must(call('GET', `/api/feedback/${waiting.token}`))).expired, true);
await must(call('POST', `/api/feedback/${waiting.token}`, { body: { rating: 5 } }), 410);
ok('links stop working after 14 days');

// Another hotel's staff cannot see these answers.
const other = (await must(call('POST', '/api/auth/staff/login', { body: { email: process.env.SEED_ADMIN_EMAIL || 'admin@anemos.local', password: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!' } }))).token;
const otherPage = await must(call('GET', '/api/staff/feedback?days=365', { token: other }));
assert.ok(!otherPage.items.some((f) => [tokenA, tokenB, tokenC].includes(f.token)), 'no answers leak to another hotel');
ok('each hotel sees only its own feedback');

deskSocket.close();
guestSocket.close();
await pool.end();
console.log('All feedback checks passed.');
