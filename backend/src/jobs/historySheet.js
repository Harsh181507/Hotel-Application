// Every stay that has checked out is written to the hotel's own Google Sheet (Settings), one row
// per stay. If the bill changes after that, a second row holds only the difference, so adding
// up a column stays right. A row that fails is tried again, so nothing is lost while Google is down.
// The other tabs (Front desk, Kitchen, Housekeeping...) get every line of the History page: who did what, and when.
import { query } from '../db/pool.js';
import { CHANGED } from '../lib/sheetSales.js';
import { BILL_TOTALS } from '../lib/billing-sql.js';
import { addTabs, appendTo, fillSheet, readSheet, renameTab } from '../lib/googleSheets.js';
import { AREAS } from '../lib/history.js';
import { WORK_TABS, tabOf } from '../lib/workTabs.js';

const BATCH = 100;
const RETRY_MS = Number(process.env.HISTORY_RETRY_MS || 5 * 60_000);
export const HISTORY_HEADER = ['Checked in', 'Checked out', 'Room', 'Guest name', 'Phone', 'Stay no.', 'Items', 'Items total', 'Discount', 'GST',
  'Bill total', 'Paid', 'Still due', 'Paid by', 'Status', 'UPI reference'];
const OLD_TAB = 'Work history'; // up to December 2026 all lines were in this one tab
const WORK_HEADER = ['Date and time', 'Room', 'Guest', 'Stay no.', 'Done by', 'What', 'Details', 'Part', 'Line no.'];
const HOW = { cash: 'Cash', upi: 'UPI', card: 'Card', advance: 'Advance', other: 'Other' };

// stays.sheet_saved is the bill as the sheet has it (NULL = not there yet).
const NOW = "jsonb_build_object('items', t.items, 'discount', t.discount, 'gst', t.gst, 'total', t.total, 'paid', t.paid)";
// What was received in each way: {"cash": 20000, "upi": 30000}. Saved too, but not compared: older rows were saved without it.
export const WAYS = `COALESCE((SELECT jsonb_object_agg(w.method, w.n) FROM (
  SELECT method, sum(amount_paise)::int AS n FROM payments WHERE stay_id = s.id AND status = 'confirmed' GROUP BY method) w), '{}')`;
/** The references of the payments that were received, "4012..., 4013...". Also saved and not compared. */
export const REFS = `COALESCE((SELECT string_agg(utr, ', ' ORDER BY id) FROM payments WHERE stay_id = s.id AND status = 'confirmed' AND utr <> ''), '')`;
/** The sheet has this stay's bill as it is now. (Use with BILL_TOTALS.) */
export const IN_SHEET = `s.sheet_saved IS NOT NULL AND s.sheet_saved - 'ways' - 'refs' = ${NOW}`;
// Ratings are not written to the sheet, so their history lines do not wait for it.
export const LINE_SAVED = "(a.in_sheet OR a.action LIKE 'Feedback: %')";
const PENDING = `FROM stays s ${BILL_TOTALS}
  WHERE s.hotel_id = $1 AND NOT s.active
    AND (s.sheet_saved IS NULL OR (s.checked_out_at > now() - interval '90 days' AND s.sheet_saved - 'ways' - 'refs' <> ${NOW}))`;

const busy = new Map(); // hotel id -> the save that is running
const errors = new Map(); // hotel id -> { message, at }

export const localTime = (d, timeZone) => d.toLocaleString('sv-SE', { timeZone }).slice(0, 16);

/** "UPI" when everything came one way, "Cash 200, UPI 300" when it was split. */
export function waysText(ways) {
  const list = Object.keys(HOW).map((how) => [how, ways[how]]).filter(([, n]) => n);
  return list.map(([how, n]) => (list.length > 1 ? `${HOW[how]} ${n / 100}` : HOW[how])).join(', ');
}

/** The references in `refs` that `there` does not have yet. */
export const newRefs = (refs, there) => refs.split(', ').filter((r) => r && !there.split(', ').includes(r)).join(', ');

function rowOf(s, timezone, withRefs) {
  const old = s.sheet_saved;
  const part = (key) => (s.now[key] - (old?.[key] ?? 0)) / 100;
  const due = s.now.total - s.now.paid;
  // A later row has only the difference, also for how it was paid. A row from before that was saved has just the names.
  const ways = !old ? s.ways : old.ways && Object.fromEntries([...new Set([...Object.keys(s.ways), ...Object.keys(old.ways)])].map((k) => [k, (s.ways[k] ?? 0) - (old.ways[k] ?? 0)]));
  return [
    localTime(s.checked_in_at, timezone), localTime(s.checked_out_at, timezone), s.room, s.guest_name, s.guest_phone, s.id,
    old ? CHANGED : (s.lines ?? 'Nothing on the bill').slice(0, 5000),
    part('items'), part('discount'), part('gst'), part('total'), part('paid'), (due - (old ? old.total - old.paid : 0)) / 100,
    ways ? waysText(ways) : Object.keys(s.ways).map((k) => HOW[k]).join(', '),
    due > 0 ? 'Due' : due < 0 ? 'Paid too much' : s.now.total ? 'Paid' : 'No bill',
    ...(withRefs ? [newRefs(s.refs, old?.refs ?? '')] : []),
  ];
}

/**
 * Looks at the headings of the first tab. A sheet from before there was a "UPI reference" column gets
 * that heading; if the hotel uses column P for something else, it is left alone (refs: false).
 */
export async function headings(sheet) {
  const [[head = []]] = await readSheet(sheet, ['A1:P1']);
  const cell = (i) => String(head[i] ?? '').trim();
  if (cell(0) === WORK_HEADER[0]) throw new Error('The tab with the stays is not the first one in the sheet any more. Move it back to the first place.');
  const ok = HISTORY_HEADER.slice(0, 15).every((h, i) => cell(i) === h);
  if (ok && !cell(15)) await fillSheet(sheet, [{ range: 'P1', values: [[HISTORY_HEADER[15]]] }]);
  return { ok, refs: !head.length || (ok && ['', HISTORY_HEADER[15]].includes(cell(15))) };
}

async function save(hotelId) {
  for (;;) {
    const { rows: [hotel] } = await query('SELECT history_sheet_id AS sheet, timezone FROM hotels WHERE id = $1', [hotelId]);
    if (!hotel?.sheet) return;
    const { rows: stays } = await query(
      `SELECT s.id, s.guest_name, s.guest_phone, s.checked_in_at, s.checked_out_at, s.sheet_saved, ${NOW} AS now,
              (SELECT number FROM rooms r WHERE r.id = s.room_id) AS room,
              (SELECT string_agg(c.description, '; ' ORDER BY c.id) FROM charges c WHERE c.stay_id = s.id AND c.voided_at IS NULL) AS lines,
              ${WAYS} AS ways, ${REFS} AS refs
         ${PENDING} ORDER BY s.checked_out_at, s.id LIMIT ${BATCH}`,
      [hotelId],
    );
    if (!stays.length) return;
    const { refs } = await headings(hotel.sheet);
    await appendTo(hotel.sheet, HISTORY_HEADER, stays.map((s) => rowOf(s, hotel.timezone, refs)));
    await query(
      `UPDATE stays s SET sheet_saved = x.saved FROM unnest($1::int[], $2::jsonb[]) AS x(id, saved)
        WHERE s.id = x.id AND EXISTS (SELECT 1 FROM hotels WHERE id = $3 AND history_sheet_id = $4)`,
      [stays.map((s) => s.id), stays.map((s) => JSON.stringify({ ...s.now, ways: s.ways, refs: s.refs })), hotelId, hotel.sheet],
    );
  }
}

const compared = new Set(); // sheets whose line numbers were compared since the app started

/** Adds rows (WORK_HEADER) at the bottom of the tabs they belong to. */
async function addToTabs(sheet, rows, tab) {
  for (const name of WORK_TABS) {
    const own = rows.filter((r) => tab(r) === name);
    for (let i = 0; i < own.length; i += 2000) await appendTo(sheet, WORK_HEADER, own.slice(i, i + 2000), name);
  }
}

/** Makes the tabs, and sorts the lines of the old "Work history" tab into them. Returns the line numbers in the tabs. */
async function openTabs(sheet) {
  const there = await addTabs(sheet, WORK_TABS, WORK_HEADER);
  const known = new Set((await readSheet(sheet, WORK_TABS.map((name) => `'${name}'!I2:I`))).flat().map((r) => Number(r[0])));
  if (there.includes(OLD_TAB)) {
    const [old] = await readSheet(sheet, [`'${OLD_TAB}'!A2:I`]);
    const rows = old.filter((r) => r[5] && !known.has(Number(r[8])));
    await addToTabs(sheet, rows, (r) => tabOf(String(r[7] ?? ''), String(r[5])));
    rows.forEach((r) => known.add(Number(r[8])));
    await renameTab(sheet, OLD_TAB, `${OLD_TAB} (old)`); // nothing in it is deleted; the new name says that it is done
  }
  return known;
}

/** One tab for each part of the hotel: every line once, oldest first. */
async function saveWork(hotelId) {
  let known; // lines that are in the tabs already: the same sheet was connected again, or Google answered too late
  let sheet;
  try {
    for (;;) {
      const { rows: [hotel] } = await query('SELECT history_sheet_id AS sheet, timezone FROM hotels WHERE id = $1', [hotelId]);
      sheet = hotel?.sheet;
      if (!sheet) return;
      const { rows: lines } = await query(
        `SELECT a.id::int AS id, a.created_at, a.stay_id, a.area, a.action, a.detail, a.by_guest, st.name AS staff, st.role, s.guest_name, r.number AS room
           FROM activity_log a LEFT JOIN staff st ON st.id = a.staff_id LEFT JOIN stays s ON s.id = a.stay_id LEFT JOIN rooms r ON r.id = s.room_id
          WHERE a.hotel_id = $1 AND NOT ${LINE_SAVED} ORDER BY a.id LIMIT 1000`,
        [hotelId],
      );
      if (!lines.length && compared.has(sheet)) return; // after a start the tabs are made even when there is nothing new
      known ??= compared.has(sheet) ? new Set() : await openTabs(sheet);
      const roles = new Map(lines.map((l) => [l.id, l.role]));
      await addToTabs(sheet, lines.filter((l) => !known.has(l.id)).map((l) => [
        localTime(l.created_at, hotel.timezone), l.room ?? (l.area === 'housekeeping' && /^Room ([^,]+)/.exec(l.detail)?.[1] || ''), l.guest_name ?? '', l.stay_id ?? '',
        l.staff ?? (l.by_guest ? 'Guest' : ''), l.action, l.detail, AREAS[l.area] ?? 'Guest', l.id,
      ]), (r) => tabOf(r[7], r[5], roles.get(r[8])));
      await query(
        'UPDATE activity_log SET in_sheet = true WHERE id = ANY($1::bigint[]) AND EXISTS (SELECT 1 FROM hotels WHERE id = $2 AND history_sheet_id = $3)',
        [lines.map((l) => l.id), hotelId, sheet],
      );
      compared.add(sheet);
    }
  } catch (err) {
    compared.delete(sheet); // the tabs are looked at again, and made again if somebody deleted one
    throw err;
  }
}

/** Writes what is missing in one hotel's sheet. Never throws: the error is shown in Settings. */
export function saveHotelHistory(hotelId) {
  if (!busy.has(hotelId)) {
    busy.set(hotelId, save(hotelId).then(() => saveWork(hotelId))
      .then(() => errors.delete(hotelId))
      .catch((err) => {
        errors.set(hotelId, { message: err.message, at: Date.now() });
        console.error(`[history sheet] hotel ${hotelId}:`, err.message);
      })
      .finally(() => busy.delete(hotelId)));
  }
  return busy.get(hotelId);
}

export const historyError = (hotelId) => errors.get(hotelId)?.message;

/** Milliseconds until a sheet that failed should be tried again. */
export const historyRetry = () => (errors.size ? RETRY_MS : Infinity);

/** Every hotel with a sheet; one that just failed waits 5 minutes. */
export async function saveAllHistory(retryMs = RETRY_MS) {
  const { rows } = await query("SELECT id FROM hotels WHERE history_sheet_id <> ''");
  for (const id of errors.keys()) if (!rows.some((h) => h.id === id)) errors.delete(id);
  for (const { id } of rows) {
    if (Date.now() - (errors.get(id)?.at ?? 0) >= retryMs) await saveHotelHistory(id);
  }
}

export async function historySheetState(hotelId) {
  const { rows: [{ sheet }] } = await query('SELECT history_sheet_id AS sheet FROM hotels WHERE id = $1', [hotelId]);
  const waiting = sheet ? (await query(`SELECT count(*)::int AS n ${PENDING}`, [hotelId])).rows[0].n : 0;
  return { link: sheet ? `https://docs.google.com/spreadsheets/d/${sheet}/edit` : '', waiting, error: errors.get(hotelId)?.message ?? '' };
}

/** Another sheet gets every past stay from the start; '' stops saving. */
export async function setHistorySheet(hotelId, sheet) {
  await busy.get(hotelId); // rows on their way to the old sheet are finished first
  await query(
    `WITH changed AS (UPDATE hotels SET history_sheet_id = $2 WHERE id = $1 AND history_sheet_id <> $2 RETURNING id)
     , again AS (UPDATE activity_log SET in_sheet = false WHERE hotel_id = (SELECT id FROM changed) AND in_sheet)
     UPDATE stays SET sheet_saved = NULL WHERE hotel_id = (SELECT id FROM changed) AND sheet_saved IS NOT NULL`,
    [hotelId, sheet],
  );
  errors.delete(hotelId);
  compared.delete(sheet);
}
