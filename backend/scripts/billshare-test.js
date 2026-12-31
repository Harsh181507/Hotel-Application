// Sending a bill on WhatsApp: the PDF, its private link and the message.
// Start the app on a practice database, then:  npm run test:billshare
import assert from 'node:assert/strict';
import { pool } from '../src/db/pool.js';
import { billText } from '../src/lib/billlink.js';
import { billFileName } from '../src/lib/billpdf.js';

const API = process.env.API_URL || `http://localhost:${process.env.PORT || 4000}`;
const ADMIN = { email: process.env.SEED_ADMIN_EMAIL || 'admin@anemos.local', password: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!' };
const ok = (msg) => console.log(`  ok  ${msg}`);
async function call(method, path, token, body) {
  const res = await fetch(API + path, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  assert.ok(res.ok, `${method} ${path} -> ${res.status} ${res.ok ? '' : await res.text()}`);
  return res.status === 204 ? null : res.json();
}
const { token } = await call('POST', '/api/auth/staff/login', null, ADMIN);
const before = await call('GET', '/api/staff/settings', token);
const stays = [];
const checkIn = async (guestName, guestPhone = '') => {
  const room = (await call('GET', '/api/staff/rooms', token)).find((r) => !r.stay);
  const inn = await call('POST', `/api/staff/rooms/${room.id}/checkin`, token, { guestName, guestPhone, guestLogin: `bs${Date.now().toString(36)}` });
  stays.push(inn.stay.id);
  return { id: inn.stay.id, room, inn };
};
const bill = (id) => call('GET', `/api/staff/billing/stays/${id}`, token);
const add = (id, kind, description, amountPaise) => call('POST', `/api/staff/billing/stays/${id}/charges`, token, { kind, description, amountPaise });
try {
  await call('PUT', '/api/staff/settings', token, { address: '12 Example Road, Sample Town', phone: '+91 90000 00000', upi_id: 'sample@okaxis', tax_food_pct: 5 });
  const a = await checkIn('Asha Sample', '98765 43210');
  let b = await bill(a.id);
  assert.equal(b.pdf, ''); assert.equal(b.whatsappText, '');
  ok('an empty bill has nothing to send');

  b = await add(a.id, 'restaurant', 'Dinner', 100_000);
  assert.match(b.pdf, new RegExp(`^/bill/${a.id}-[\\w-]{24}\\.pdf$`));
  let res = await fetch(API + b.pdf);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(res.headers.get('content-disposition'), `inline; filename="Room-${a.room.number}-Asha-Sample.pdf"`);
  assert.match(res.headers.get('cache-control'), /no-store/);
  const first = Buffer.from(await res.arrayBuffer());
  assert.equal(first.subarray(0, 5).toString(), '%PDF-');
  ok(`the link opens the PDF without a login (${Math.round(first.length / 1024)} KB)`);

  const link = billText(b, 'https://hotel.example');
  for (const x of [`*${before.name}*`, 'Bill so far, Room', 'Asha Sample', '*Total: ₹1,050*', '*Left to pay: ₹1,050*', 'UPI ID: sample@okaxis', `https://hotel.example${b.pdf}`, 'Call us on +91 90000 00000']) assert.ok(link.includes(x), `${x}\n${link}`);
  assert.ok(!link.includes('Dinner'));
  const full = billText(b, 'http://localhost:4000');
  assert.ok(full.includes('Dinner: ₹1,000') && full.includes('GST 5%: ₹50') && !full.includes('.pdf'), full);
  assert.equal(billFileName({ stay: { roomNumber: 'A/12', guestName: 'José "D’Souza"  Jr.' } }), 'Room-A-12-Jose-D-Souza-Jr.pdf');
  ok('the message has the total and the link; without a link every line is written out');

  // Each bill only has its own link, and no part of it can be changed.
  const c = await checkIn('Ravi Sample');
  const other = await add(c.id, 'extra', 'Laundry', 5_000);
  const code = b.pdf.slice(b.pdf.indexOf('-'));
  for (const bad of [`/bill/${c.id}${code}`, b.pdf.replace(/.(\.pdf)$/, (m) => (m[0] === 'A' ? 'B' : 'A') + m.slice(1)), `/bill/${a.id}.pdf`, `/bill/${a.id}-.pdf`, `/bill/0${b.pdf.slice(6)}`, '/bill/x', `${b.pdf}x`]) {
    res = await fetch(API + bad);
    assert.ok([400, 404].includes(res.status), `${bad} -> ${res.status}`);
  }
  assert.notEqual(other.pdf.slice(other.pdf.indexOf('-')), code);
  ok('changed and guessed links open nothing');

  // A payment the front desk still has to check is not asked for again.
  const g = (await call('POST', '/api/auth/guest/login', null, { room: new URL(a.inn.link).searchParams.get('room'), guestId: a.inn.guestId, code: a.inn.code })).token;
  await call('POST', '/api/guest/payments', g, { whole: true, chargeIds: [] });
  b = await bill(a.id);
  await pool.query(`UPDATE hotels SET review_url = 'https://g.page/r/sample/review'`);
  assert.doesNotMatch((await bill(a.id)).whatsappText, /Google/);
  assert.match(b.whatsappText, /UPI payment being checked: ₹1,050/); assert.doesNotMatch(b.whatsappText, /Left to pay/);
  await call('POST', `/api/staff/billing/payments/${b.payments[0].id}/confirm`, token, {});
  await call('POST', `/api/staff/stays/${a.id}/checkout`, token);
  b = await bill(a.id);
  assert.match(b.whatsappText, new RegExp(`Bill no\\. ${a.id}, `)); assert.match(b.whatsappText, /Paid by UPI: ₹1,050/); assert.doesNotMatch(b.whatsappText, /Left to pay|being checked/);
  assert.match(b.whatsappText, /rate us on Google:\nhttps:\/\/g\.page\/r\/sample\/review\n/);
  await pool.query(`UPDATE hotels SET review_url = ''`);
  assert.doesNotMatch((await bill(a.id)).whatsappText, /Google/);
  // A number typed while sending is kept, also after check-out; nothing else can be changed then.
  await call('PATCH', `/api/staff/stays/${a.id}`, token, { guestPhone: '98765 43211' });
  assert.equal((await bill(a.id)).stay.guestPhone, '98765 43211');
  res = await fetch(`${API}/api/staff/stays/${a.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ guestName: 'Other', guestPhone: '98765 43212' }) });
  assert.equal(res.status, 404);
  const last = Buffer.from(await (await fetch(API + b.pdf)).arrayBuffer());
  assert.ok(!last.equals(first));
  ok('the same link shows the newest bill, also after check-out');

  const h = await checkIn('आशा');
  b = await add(h.id, 'restaurant', 'Lunch', 20_000);
  assert.equal(b.pdf, ''); assert.match(b.whatsappText, /Lunch: ₹200/);
  ok('a name in Hindi letters: the bill goes out as text');

  b = await bill(c.id);
  await call('POST', `/api/staff/stays/${c.id}/checkout`, token);
  await pool.query('DELETE FROM stays WHERE id = $1', [c.id]); // what the 7-day clean-up does
  res = await fetch(API + b.pdf);
  assert.equal(res.status, 404); assert.match(await res.text(), /no longer online/);
  ok('after the 7-day clean-up the link says the bill is no longer online');
  console.log('All bill sending checks passed.');
} finally {
  for (const id of stays) await fetch(`${API}/api/staff/stays/${id}/checkout`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  await call('PUT', '/api/staff/settings', token, { address: before.address, phone: before.phone, upi_id: before.upi_id, tax_food_pct: before.tax_food_pct });
  await pool.end();
}
