// Menu photos from Google Drive, end to end. Starts its own copy of the server (port 4703)
// wired to a fake Drive. Needs the same database settings as the app:
//   DATABASE_URL=... JWT_SECRET=... OWNER_PASSWORD=... npm run test:drive
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { pool } from '../src/db/pool.js';
import { dishFinder } from '../src/lib/drivePhotos.js';

const ok = (msg) => console.log(`  ok  ${msg}`);
const PORT = 4703;
const API = `http://localhost:${PORT}`;

// ---- fake Drive ----
const jpg = (text) => Buffer.concat([Buffer.from([255, 216, 255]), Buffer.from(text)]);
const pid = (x) => `photo-${x.repeat(16)}`;
const entry = (id, name, kind = 'file/d') => `<div class="flip-entry" id="entry-${id}"><a href="https://drive.google.com/${kind}/${id}/view"><div class="flip-entry-title">${name}</div></a></div>`;
const folderPage = `<div class="flip-entries">${[
  entry(pid('a'), 'dal_tadka (1).JPG'), entry(pid('b'), 'Mac &amp; Cheese.png'), entry(pid('c'), 'Gulab Jamun.jpeg'), entry(pid('d'), 'price list.pdf'),
  entry(pid('e'), 'Old.jpg', 'drive/folders'), entry(pid('f'), 'Beach.jpg'), entry(pid('g'), 'Notes.jpg'), entry(pid('h'), 'Huge.jpg')].join('')}</div>`;
let strayRequests = 0;
const stray = http.createServer((_req, res) => { strayRequests++; res.end(jpg('stolen')); });
await new Promise((r) => stray.listen(0, r));
const fake = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const id = url.searchParams.get('id') ?? '';
  const to = (location) => { res.writeHead(302, { location }); res.end(); };
  if (url.pathname === '/embeddedfolderview') {
    if (id.startsWith('private')) return to('https://accounts.google.com/');
    if (id.startsWith('busy')) { res.writeHead(503); return res.end(); }
    return res.end(id.startsWith('empty') ? '<div class="flip-entries"></div>' : folderPage);
  }
  if (url.pathname === '/small') return res.end(jpg(url.searchParams.get('of')));
  if (id === pid('b')) return to(`http://localhost:${stray.address().port}/x`); // not Google
  if (id === pid('g')) return res.end('<html>not a photo</html>');
  if (id === pid('h')) return res.end(jpg('x'.repeat(1_100_000)));
  return to(`/small?of=${id}`);
});
await new Promise((r) => fake.listen(0, r));

const server = spawn(process.execPath, ['src/server.js'], {
  env: { ...process.env, PORT: String(PORT), REDIS_URL: '', GOOGLE_SERVICE_ACCOUNT_JSON: '', GOOGLE_DRIVE_URL: `http://localhost:${fake.address().port}` },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
const stop = () => { server.kill(); fake.close(); stray.close(); };
process.on('exit', stop);

async function call(method, path, token, body) {
  const res = await fetch(API + path, {
    method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}
const must = async (...args) => {
  const r = await call(...args);
  assert.ok(r.status >= 200 && r.status < 300, `${args[0]} ${args[1]}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};
const refused = async (status, ...args) => {
  const r = await call(...args);
  assert.equal(r.status, status, `${args[0]} ${args[1]}: ${JSON.stringify(r.data)}`);
  return r.data?.error;
};
const D = '/api/staff/dining';
const folder = (name) => `https://drive.google.com/drive/folders/${name.padEnd(30, 'x')}?usp=sharing`;

try {
  for (let i = 0; !(await fetch(`${API}/health`).catch(() => null))?.ok; i++) {
    assert.ok(i < 80, `server did not start:\n${serverLog}`);
    await new Promise((r) => setTimeout(r, 150));
  }
  const find = dishFinder([{ id: 1, name: 'Paneer Tikka' }, { id: 2, name: 'Gulab Jamun (2 pcs)' }, { id: 3, name: 'Thali (Small)' }, { id: 4, name: 'Thali (Large)' }, { id: 5, name: 'पनीर टिक्का' }]);
  assert.deepEqual(['PANEER_tikka (1).JPG', 'Gulab Jamun.png', 'Gulab Jamun (2 pcs).png', 'Thali.jpg', 'thali-large.jpg', 'पनीर टिक्का.jpg', '(1).jpg', 'Tikka.jpg'].map(find), [1, 2, 2, null, 4, 5, null, null]);
  ok('photos find their dish by name, also with (1), "2 pcs" or Hindi; an unclear name is left alone');

  const owner = (await must('POST', '/api/owner/login', null, { password: process.env.OWNER_PASSWORD })).token;
  const stamp = Date.now();
  const password = crypto.randomBytes(12).toString('hex');
  const newHotel = async (name) => {
    const login = `${name}${stamp}`.toLowerCase();
    await must('POST', '/api/owner/hotels', owner, { name: `${name} ${stamp}`, adminLogin: login, adminPassword: password, paidUntil: '2030-12-31' });
    return (await must('POST', '/api/auth/staff/login', null, { email: login, password })).token;
  };
  const admin = await newHotel('Drive');
  const other = await newHotel('Elsewhere');
  await must('POST', '/api/staff/users', admin, { name: 'Kitchen', login: `kitchen${stamp}`, password, role: 'kitchen', floors: '' });
  const kitchen = (await must('POST', '/api/auth/staff/login', null, { email: `kitchen${stamp}`, password })).token;
  const add = (name) => must('POST', `${D}/items`, admin, { category: 'Main', name, price_paise: 10000 });
  const [dal, mac, jamun] = [await add('Dal Tadka'), await add('Mac & Cheese'), await add('Gulab Jamun (2 pcs)')];

  for (const link of ['https://evil.example/drive/folders/aaaaaaaaaaaaaaaaaaaa', 'https://drive.google.com.evil.example/drive/folders/aaaaaaaaaaaaaaaaaaaa', 'hello']) await refused(400, 'POST', `${D}/drive`, admin, { link });
  assert.match(await refused(400, 'POST', `${D}/drive`, admin, { link: folder('private-') }), /Anyone with the link/);
  await refused(502, 'POST', `${D}/drive`, admin, { link: folder('busy-') });
  assert.equal((await must('GET', `${D}/drive`, admin)).link, '');
  assert.deepEqual(await must('POST', `${D}/drive`, admin, { link: folder('empty-') }), []);
  ok('a wrong link, a private folder and a busy Drive give a clear message');

  const photos = await must('POST', `${D}/drive`, admin, { link: folder('menu-') });
  assert.deepEqual(photos.map((p) => [p.name, p.itemId]), [['dal_tadka (1).JPG', dal.id], ['Mac & Cheese.png', mac.id], ['Gulab Jamun.jpeg', jamun.id], ['Beach.jpg', null], ['Notes.jpg', null], ['Huge.jpg', null]]);
  assert.equal((await must('GET', `${D}/drive`, admin)).link, folder('menu-').split('?')[0]);
  assert.equal((await must('GET', `${D}/drive`, other)).link, '');
  ok('only photos are listed, each with its dish; the folder is remembered for this hotel only');

  const seen = await must('GET', `${D}/drive/${pid('a')}`, admin);
  assert.equal(seen.dataUrl, `data:image/jpeg;base64,${jpg(pid('a')).toString('base64')}`);
  const give = (item, photo) => [`POST`, `${D}/items/${item}/drive`, admin, { photo }];
  const first = await must(...give(dal.id, pid('a')));
  const picture = async (id) => { const r = await fetch(`${API}/api/images/${id}`); return r.ok ? Buffer.from(await r.arrayBuffer()) : r.status; };
  assert.deepEqual(await picture(first.image_id), jpg(pid('a')));
  const second = await must(...give(dal.id, pid('f')));
  assert.deepEqual(await picture(second.image_id), jpg(pid('f')));
  assert.equal(await picture(first.image_id), 404, 'the replaced photo is gone');
  assert.equal(second.price_paise, 10000);
  ok('a photo is copied to its dish; a replaced photo is removed');

  // The same picture on another dish and on the payment page stays when one dish changes.
  await must('PUT', `${D}/items/${mac.id}`, admin, { category: 'Main', name: 'Mac & Cheese', price_paise: 10000, image_id: second.image_id });
  const third = await must(...give(dal.id, pid('a')));
  assert.deepEqual(await picture(second.image_id), jpg(pid('f')));
  await must('PUT', '/api/staff/settings', admin, { ...await must('GET', '/api/staff/settings', admin), payment_qr_image_id: third.image_id });
  await must(...give(dal.id, pid('c')));
  assert.deepEqual(await picture(third.image_id), jpg(pid('a')));
  ok('a picture that is still used somewhere else is kept');

  for (const x of ['b', 'g', 'h']) await refused(502, ...give(jamun.id, pid(x)));
  assert.equal(strayRequests, 0, 'only Google addresses are followed');
  await refused(400, ...give(jamun.id, '../../etc/passwd'));
  assert.equal((await must('GET', `${D}/items`, admin)).find((i) => i.id === jamun.id).image_id, null);
  for (const x of ['b', 'g', 'h']) await refused(502, 'POST', `${D}/images/drive`, admin, { photo: pid(x) });
  await refused(400, 'POST', `${D}/images/drive`, admin, { photo: '../../etc/passwd' });
  assert.equal(strayRequests, 0);
  ok('another website, a file that is not a photo and a huge file are refused');

  // Edit item: a photo is chosen first and saved with the dish.
  const copy = await must('POST', `${D}/images/drive`, admin, { photo: pid('c') });
  assert.deepEqual(await picture(copy.id), jpg(pid('c')));
  const roti = await must('POST', `${D}/items`, admin, { category: 'Main', name: 'Roti', price_paise: 2000, image_id: copy.id });
  assert.equal(roti.image_id, copy.id);
  assert.equal((await call('POST', `${D}/items`, other, { category: 'Main', name: 'Roti', price_paise: 2000, image_id: copy.id })).status >= 400, true);
  ok('a new or edited dish can take a photo from Drive; another hotel cannot use that copy');

  await refused(404, 'POST', `${D}/items/${dal.id}/drive`, other, { photo: pid('a') });
  for (const [m, p, b] of [['GET', `${D}/drive`], ['POST', `${D}/drive`, { link: folder('menu-') }], ['GET', `${D}/drive/${pid('a')}`], ['POST', `${D}/images/drive`, { photo: pid('a') }], ['POST', `${D}/items/${dal.id}/drive`, { photo: pid('a') }]]) {
    await refused(403, m, p, kitchen, b);
    await refused(401, m, p, null, b);
  }
  assert.equal(await picture('99999999999'), 404);
  ok('the kitchen, another hotel and people without a login cannot change photos');

  const log = await must('GET', '/api/staff/history', admin);
  const lines = await must('GET', `/api/staff/history/${log.groups.find((g) => g.area === 'menu').key}`, admin);
  assert.ok(lines.some((l) => l.action === 'Dish photo changed' && l.detail === 'Dal Tadka, from Google Drive'));
  assert.doesNotMatch(serverLog, /Error/);
  ok('the change is in the history');
  console.log('All Drive photo checks passed.');
} finally {
  stop();
  await pool.end();
}
