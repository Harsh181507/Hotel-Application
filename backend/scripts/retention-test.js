// Guest backup to Google Sheets + temporary chats, end to end.
// Starts its own copy of the server (port 4701) wired to a fake Google
// (signs in with a throwaway key, records the rows), so no real Google
// account is touched. Needs the same database settings as the app:
//   DATABASE_URL=... JWT_SECRET=... OWNER_PASSWORD=... npm run test:retention
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { pool } from '../src/db/pool.js';

const ok = (msg) => console.log(`  ok  ${msg}`);
const PORT = 4701;
const API = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (check, ms = 15000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) return false;
    await sleep(200);
  }
  return true;
};

// ---- fake Google: token endpoint + Sheets append ----
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const account = {
  type: 'service_account',
  client_email: 'backup-test@fictional-project.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
};
const google = { rows: [], failing: false, tokens: 0, badSignatures: 0, rawOnly: true };
const fake = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (req.url === '/token') {
    const assertion = new URLSearchParams(body).get('assertion') || '';
    const [h, p, sig] = assertion.split('.');
    const valid = sig && crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, 'base64url'));
    const claims = valid ? JSON.parse(Buffer.from(p, 'base64url')) : {};
    if (!valid || claims.iss !== account.client_email || !claims.scope.includes('spreadsheets')) {
      google.badSignatures++;
      return send(400, { error: 'invalid_grant' });
    }
    google.tokens++;
    return send(200, { access_token: 'fake-access-token', expires_in: 3600 });
  }
  if (req.headers.authorization !== 'Bearer fake-access-token') return send(401, { error: { message: 'no token' } });
  if (google.failing) return send(503, { error: { message: 'The service is currently unavailable.' } });
  if (req.method === 'GET' && req.url.includes('/values/')) return send(200, google.rows.length ? { values: [google.rows[0]] } : {});
  if (req.method === 'POST' && req.url.includes(':append')) {
    if (!req.url.includes('valueInputOption=RAW')) google.rawOnly = false;
    google.rows.push(...JSON.parse(body).values);
    return send(200, { updates: { updatedRows: 1 } });
  }
  return send(404, { error: { message: 'not found' } });
});
await new Promise((r) => fake.listen(0, r));
const GOOGLE = `http://localhost:${fake.address().port}`;

// ---- our server, pointed at the fake Google ----
const server = spawn(process.execPath, ['src/server.js'], {
  env: {
    ...process.env,
    PORT: String(PORT),
    REDIS_URL: '',
    RETENTION_CHECK_MS: '500',
    CHAT_KEEP_HOURS: '1',
    GOOGLE_SERVICE_ACCOUNT_JSON: Buffer.from(JSON.stringify(account)).toString('base64'),
    GOOGLE_SHEET_ID: 'fictional-sheet-id',
    GOOGLE_TOKEN_URL: `${GOOGLE}/token`,
    GOOGLE_SHEETS_URL: GOOGLE,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
const stop = () => { server.kill(); fake.close(); };
process.on('exit', stop);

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

try {
  assert.ok(await waitFor(async () => (await fetch(`${API}/health`).catch(() => null))?.ok), `server did not start:\n${serverLog}`);

  // Earlier test data in this database is backed up first; wait for that to finish.
  assert.ok(await waitFor(async () => (await pool.query('SELECT 1 FROM stays WHERE backed_up_at IS NULL LIMIT 1')).rowCount === 0, 60000),
    `old guests were not backed up:\n${serverLog}`);
  assert.deepEqual(google.rows[0], ['Checked in', 'Hotel', 'Room', 'Guest name', 'Phone', 'Guest ID', 'Stay no.', 'Saved at']);
  ok('the sheet gets a header row first');

  const owner = (await must(call('POST', '/api/owner/login', { body: { password: process.env.OWNER_PASSWORD } }))).token;
  const stamp = Date.now();
  const hotel = `Backup Test ${stamp}`;
  const login = `bk${stamp}`;
  await must(call('POST', '/api/owner/hotels', { token: owner, body: { name: hotel, adminLogin: login, adminPassword: 'BkTest12345!', paidUntil: '2030-12-31' } }));
  const staff = (await must(call('POST', '/api/auth/staff/login', { body: { email: login, password: 'BkTest12345!' } }))).token;
  const roomA = await must(call('POST', '/api/staff/rooms', { token: staff, body: { number: '301' } }));
  const roomB = await must(call('POST', '/api/staff/rooms', { token: staff, body: { number: '302' } }));
  const rowsOf = () => google.rows.filter((r) => r[1] === hotel);

  // Phone numbers are checked.
  await must(call('POST', `/api/staff/rooms/${roomA.id}/checkin`, { token: staff, body: { guestName: 'X', guestLogin: `x${stamp % 1e4}`, guestPhone: 'call me' } }), 400);
  await must(call('POST', `/api/staff/rooms/${roomA.id}/checkin`, { token: staff, body: { guestName: 'X', guestLogin: `x${stamp % 1e4}`, guestPhone: '12' } }), 400);
  ok('phone numbers that are not numbers are refused');

  // ---- check-in is copied to the sheet ----
  const a = await must(call('POST', `/api/staff/rooms/${roomA.id}/checkin`, {
    token: staff, body: { guestName: 'Asha Fictional', guestLogin: `asha${stamp % 1e4}`, guestPhone: '+91 98765 00001' },
  }));
  assert.equal(a.stay.guestPhone, '+91 98765 00001');
  assert.ok(await waitFor(() => rowsOf().length === 1), 'check-in reached the sheet');
  const [row] = rowsOf();
  assert.equal(row[2], '301');
  assert.equal(row[3], 'Asha Fictional');
  assert.equal(row[4], '+91 98765 00001');
  assert.equal(row[6], String(a.stay.id));
  assert.ok(google.rawOnly, 'rows are stored as plain text, never as formulas');
  assert.equal(google.badSignatures, 0);
  ok('check-in with name and phone is copied to the Google Sheet within seconds');

  // A guest without a phone is still backed up (name only).
  const noPhone = await must(call('POST', `/api/staff/rooms/${roomB.id}/checkin`, { token: staff, body: { guestName: 'Walk-in Guest', guestLogin: `walk${stamp % 1e4}` } }));
  assert.ok(await waitFor(() => rowsOf().length === 2));
  assert.equal(rowsOf()[1][4], '');
  ok('phone is optional');

  // ---- Google down: nothing is lost, the owner page shows the problem ----
  google.failing = true;
  await must(call('PATCH', `/api/staff/stays/${noPhone.stay.id}`, { token: staff, body: { guestPhone: '+91 98765 00002' } }));
  assert.ok(await waitFor(async () => (await must(call('GET', '/api/owner/hotels', { token: owner }))).backup.lastError !== ''));
  let status = (await must(call('GET', '/api/owner/hotels', { token: owner }))).backup;
  assert.equal(status.enabled, true);
  assert.ok(status.pending >= 1);
  assert.match(status.lastError, /503/);
  assert.equal(status.serviceAccount, account.client_email);
  assert.equal(status.chatKeepHours, 1);
  ok(`Google down: owner page shows "${status.lastError.slice(0, 50)}..." and ${status.pending} waiting`);

  google.failing = false;
  assert.ok(await waitFor(() => rowsOf().length === 3), 'retried after Google came back');
  assert.equal(rowsOf()[2][4], '+91 98765 00002');
  status = (await must(call('GET', '/api/owner/hotels', { token: owner }))).backup;
  assert.equal(status.lastError, '');
  assert.equal(status.pending, 0);
  ok('Google back: the waiting guest is saved, a changed phone adds a new row');

  // Unchanged details are not copied again.
  await must(call('PATCH', `/api/staff/stays/${noPhone.stay.id}`, { token: staff, body: { guestLogin: `walk2${stamp % 1e4}` } }));
  await sleep(1500);
  assert.equal(rowsOf().length, 3);
  ok('changing only the guest ID does not add a row');

  // ---- chats are deleted CHAT_KEEP_HOURS after checkout ----
  const qrA = new URL((await must(call('GET', '/api/staff/rooms', { token: staff }))).find((r) => r.id === roomA.id).link).searchParams.get('room');
  const code = (await must(call('POST', `/api/staff/stays/${a.stay.id}/new-code`, { token: staff }))).code;
  const guest = (await must(call('POST', '/api/auth/guest/login', { body: { room: qrA, guestId: `asha${stamp % 1e4}`, code } }))).token;
  await must(call('POST', '/api/guest/messages', { token: guest, body: { body: 'Could we get extra pillows?' } }));
  await must(call('POST', `/api/staff/stays/${a.stay.id}/messages`, { token: staff, body: { body: 'On the way!' } }));
  const qrB = new URL((await must(call('GET', '/api/staff/rooms', { token: staff }))).find((r) => r.id === roomB.id).link).searchParams.get('room');
  const codeB = (await must(call('POST', `/api/staff/stays/${noPhone.stay.id}/new-code`, { token: staff }))).code;
  const guestB = (await must(call('POST', '/api/auth/guest/login', { body: { room: qrB, guestId: `walk2${stamp % 1e4}`, code: codeB } }))).token;
  await must(call('POST', '/api/guest/messages', { token: guestB, body: { body: 'Still here, hello!' } }));
  const count = async (stayId) => (await pool.query('SELECT count(*)::int AS n FROM messages WHERE stay_id = $1', [stayId])).rows[0].n;
  assert.ok((await count(a.stay.id)) >= 2);

  await must(call('POST', `/api/staff/stays/${a.stay.id}/checkout`, { token: staff }));
  await sleep(1500);
  assert.ok((await count(a.stay.id)) >= 2, 'chat is kept right after checkout');
  ok('chat is kept during the stay and just after checkout');

  // Pretend the checkout was 61 minutes ago (CHAT_KEEP_HOURS=1 in this test).
  await pool.query(`UPDATE stays SET checked_out_at = now() - interval '61 minutes' WHERE id = $1`, [a.stay.id]);
  assert.ok(await waitFor(async () => (await count(a.stay.id)) === 0), 'old chat deleted');
  const { rows: [st] } = await pool.query('SELECT chat_deleted_at, guest_name, guest_phone FROM stays WHERE id = $1', [a.stay.id]);
  assert.ok(st.chat_deleted_at);
  assert.equal(st.guest_phone, '+91 98765 00001', 'guest details stay');
  assert.ok((await count(noPhone.stay.id)) >= 1, 'the guest still staying keeps their chat');
  const bill = await must(call('GET', `/api/staff/stays/${a.stay.id}/bill`, { token: staff }));
  assert.ok(bill, 'the bill is kept');
  ok('chat deleted 1 hour (CHAT_KEEP_HOURS) after checkout; guest details, bill and other chats kept');

  console.log('All backup & chat cleanup checks passed.');
} finally {
  stop();
  await pool.end();
}
