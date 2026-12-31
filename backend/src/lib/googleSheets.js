// Appends rows to Google Sheets using a Google Cloud service account: Signmozo's guest list
// (GOOGLE_SHEET_ID), and each hotel's own history sheet (its link is in the hotel's Settings).
// No extra packages: the service account signs a JWT (RS256) that Google
// exchanges for a short-lived access token.
//
// Settings (environment variables):
//   GOOGLE_SERVICE_ACCOUNT_JSON  the key file's JSON (or the same, base64-encoded)
//   GOOGLE_SHEET_ID              the long id in the sheet's link: /spreadsheets/d/<id>/edit
//   GOOGLE_SHEET_TAB             tab name, default "Guests"
// Share the sheet with the service account's e-mail address as Editor.
import crypto from 'node:crypto';

const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const SHEETS_URL = (process.env.GOOGLE_SHEETS_URL || 'https://sheets.googleapis.com').replace(/\/$/, '');
const DOCS_URL = (process.env.GOOGLE_DOCS_URL || 'https://docs.google.com').replace(/\/$/, '');
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

function readAccount() {
  const raw = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  try {
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const acc = JSON.parse(json);
    if (!acc.client_email || !acc.private_key) throw new Error('missing client_email or private_key');
    return acc;
  } catch (err) {
    console.error('[google-sheets] GOOGLE_SERVICE_ACCOUNT_JSON is not a valid key file:', err.message);
    return null;
  }
}

const account = readAccount();
const sheetId = (process.env.GOOGLE_SHEET_ID || '').trim();
const tab = (process.env.GOOGLE_SHEET_TAB || 'Guests').trim();
export const backupSheetId = sheetId;
export const googleReady = Boolean(account);
export const sheetsEnabled = Boolean(account && sheetId);
export const serviceAccountEmail = account?.client_email || '';

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
let cached = { token: '', expires: 0 };

async function accessToken() {
  if (cached.token && Date.now() < cached.expires - 60_000) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({ iss: account.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), account.private_key).toString('base64url');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google sign-in failed (${res.status}): ${data.error_description || data.error || 'unknown error'}`);
  cached = { token: data.access_token, expires: Date.now() + (data.expires_in || 3600) * 1000 };
  return cached.token;
}

async function sheets(method, path, body, id = sheetId) {
  const res = await fetch(`${SHEETS_URL}/v4/spreadsheets/${encodeURIComponent(id)}${path}`, {
    method,
    headers: { authorization: `Bearer ${await accessToken()}`, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const hint = res.status === 403 ? ` Share the sheet with ${account.client_email} as Editor.`
      : res.status === 404 ? id === sheetId ? ' Check GOOGLE_SHEET_ID and the tab name.' : ' Check the link of the sheet.' : '';
    throw new Error(`Google Sheets error ${res.status}: ${data.error?.message || 'unknown'}.${hint}`);
  }
  return data;
}

const range = (cells) => encodeURIComponent(`'${tab.replace(/'/g, "''")}'!${cells}`);
let headerChecked = false;

// Adds the rows at the bottom of the tab. The first time, writes the header
// row if the tab is empty. Values are stored as plain text (RAW), so nothing a
// guest types can become a formula.
export async function appendRows(header, rows) {
  if (!headerChecked) {
    const first = await sheets('GET', `/values/${range('A1:A1')}`);
    if (!first.values?.length) rows = [header, ...rows];
    headerChecked = true;
  }
  await sheets('POST', `/values/${range('A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values: rows });
}

/** The same for a hotel's own sheet: its first tab, whatever that is called, or the tab with this name. */
export async function appendTo(id, header, rows, name = '') {
  const at = name && encodeURIComponent(`'${name}'!`);
  const first = await sheets('GET', `/values/${at}A1:A1`, null, id);
  await sheets('POST', `/values/${at}A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values: first.values?.length ? rows : [header, ...rows] }, id);
}

/** Adds the tabs that are missing after the others, with this heading in a first row that stays in view. Returns the names that were there. */
export async function addTabs(id, names, header) {
  const book = await sheets('GET', '?fields=sheets.properties.title', null, id);
  const there = book.sheets.map((s) => s.properties.title);
  const missing = names.filter((name) => !there.includes(name));
  if (missing.length) {
    await sheets('POST', ':batchUpdate', { requests: missing.map((title) => ({ addSheet: { properties: { title, gridProperties: { rowCount: 1000, columnCount: 26, frozenRowCount: 1 } } } })) }, id);
    await fillSheet(id, missing.map((name) => ({ range: `'${name}'!A1:${String.fromCharCode(64 + header.length)}1`, values: [header] })));
  }
  return there;
}

export async function renameTab(id, from, to) {
  const book = await sheets('GET', '?fields=sheets.properties(sheetId,title)', null, id);
  const tab = book.sheets.find((s) => s.properties.title === from);
  if (tab) await sheets('POST', ':batchUpdate', { requests: [{ updateSheetProperties: { properties: { sheetId: tab.properties.sheetId, title: to }, fields: 'title' } }] }, id);
}

/** Reads ranges like "A2:O" of a hotel's sheet: a list of rows for each range. Numbers come as numbers. */
export async function readSheet(id, ranges) {
  const data = await sheets('GET', `/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&${ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&')}`, null, id);
  return data.valueRanges.map((r) => r.values ?? []);
}

/** Writes into cells that are already there: [{ range: 'N7', values: [['Cash']] }]. */
export const fillSheet = (id, data) => sheets('POST', '/values:batchUpdate', { valueInputOption: 'RAW', data }, id);

/** Guests' names and phone numbers must not be readable by everyone who has the link. */
export async function isPublicSheet(id) {
  const res = await fetch(`${DOCS_URL}/spreadsheets/d/${id}/export?format=csv`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  await res.body?.cancel();
  return res.ok || (res.status >= 300 && res.status < 400 && /googleusercontent\.com/.test(res.headers.get('location') ?? ''));
}
