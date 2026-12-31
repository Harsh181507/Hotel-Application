// Keeps the database small. Logins, menu, rooms and settings are never touched.
//  tidy():     always on. What is only useful during a stay goes 24 hours after check-out: order notes,
//              requests and routine history lines. Cleaning records go 24 hours after the cleaning. Unused photos too.
//              History lines go only after they are in the tabs of the hotel's sheet.
//  cleanUp():  finished stays older than hotels.keep_records (7 days for every hotel; Settings has no choice
//              for it), with everything in them. Only stays that are found in the hotel's own Google Sheet
//              at that moment, with the same bill, and with nothing left to pay.
import { query, transaction } from '../db/pool.js';
import { BILL_TOTALS } from '../lib/billing-sql.js';
import { fillSheet, readSheet, sheetsEnabled } from '../lib/googleSheets.js';
import { record } from '../lib/history.js';
import { REQUEST_LABELS } from '../lib/requestTypes.js';
import { forgetPhoto } from '../lib/photos.js';
import { staysOf } from '../lib/sheetSales.js';
import { HISTORY_HEADER, IN_SHEET, LINE_SAVED, REFS, WAYS, headings, historyError, localTime, newRefs, saveHotelHistory, waysText } from './historySheet.js';

export const KEEP = { '': '', '7d': '7 days', 1: '1 month', 3: '3 months', 6: '6 months' };
const age = (keep) => (keep === '7d' ? '7 days' : `${Number(keep)} months`);

const ORDER_LINES = '^Order #[0-9]+ (placed|accepted by the kitchen|on the way|delivered)$';
const REQUEST_LINES = `^((${Object.values(REQUEST_LABELS).join('|')}) request( .*)?|Given to .*|Handed the job back)$`;

export async function tidy() {
  await query(`UPDATE orders o SET note = '' FROM stays s WHERE s.id = o.stay_id AND o.note <> '' AND NOT s.active AND s.checked_out_at < now() - interval '24 hours'`);
  // "Checked in" always stays, so a stay is never without history (schema.sql would fill it in again).
  await query(`DELETE FROM activity_log a USING stays s WHERE s.id = a.stay_id AND NOT s.active AND s.checked_out_at < now() - interval '24 hours' AND a.in_sheet AND a.action ~ $1`, [ORDER_LINES]);
  await query(`DELETE FROM activity_log a USING stays s WHERE s.id = a.stay_id AND NOT s.active AND s.checked_out_at < now() - interval '24 hours' AND a.in_sheet AND a.action ~ $1`, [REQUEST_LINES]);
  await query(`DELETE FROM activity_log WHERE stay_id IS NULL AND area = 'housekeeping' AND in_sheet AND created_at < now() - interval '24 hours'`);
  // Each request and cleaning also has its history line, which stays until it is in the sheet: nothing is lost here.
  await query(`DELETE FROM requests q USING stays s WHERE s.id = q.stay_id AND NOT s.active AND s.checked_out_at < now() - interval '24 hours'`);
  await query(`DELETE FROM hk_cleanings WHERE finished_at < now() - interval '24 hours'`);
  const { rows: gone } = await query(`DELETE FROM images i WHERE i.created_at < now() - interval '24 hours'
     AND NOT EXISTS (SELECT 1 FROM menu_items m WHERE m.image_id = i.id) AND NOT EXISTS (SELECT 1 FROM hotels h WHERE h.payment_qr_image_id = i.id) RETURNING i.id`);
  gone.forEach((img) => forgetPhoto(img.id));
}

// Nothing left to pay, nothing waiting to be checked, and saved exactly like this in the sheet.
const OLD = `FROM stays s ${BILL_TOTALS}
  WHERE s.hotel_id = $1 AND NOT s.active AND s.checked_out_at < now() - $2::interval AND t.total <= t.paid AND ${IN_SHEET}
    AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.stay_id = s.id AND p.status = 'pending')
    AND NOT EXISTS (SELECT 1 FROM activity_log a WHERE a.stay_id = s.id AND NOT ${LINE_SAVED})${sheetsEnabled ? ' AND s.backed_up_at IS NOT NULL' : ''}`;

const busy = new Map(); // hotel id -> the clean-up that is running
const last = new Map(); // hotel id -> { stays, kept, at } or { error, at }

async function run(hotelId) {
  const { rows: [hotel] } = await query('SELECT history_sheet_id AS sheet, keep_records AS keep, timezone FROM hotels WHERE id = $1', [hotelId]);
  if (!hotel?.sheet || !hotel.keep) return;
  await saveHotelHistory(hotelId);
  if (historyError(hotelId)) throw new Error(historyError(hotelId));
  const { rows: old } = await query(`SELECT s.id, s.checked_out_at, t.total, t.paid, ${WAYS} AS ways, ${REFS} AS refs ${OLD} ORDER BY s.id`, [hotelId, age(hotel.keep)]);
  const done = { stays: 0, kept: 0 };
  if (old.length) {
    const { ok, refs } = await headings(hotel.sheet);
    const [rows] = await readSheet(hotel.sheet, ['A2:P']);
    if (!ok) {
      throw new Error(`Nothing was deleted, because the headings in the first row of the sheet are not right. They should be: ${HISTORY_HEADER.join(', ')}.`);
    }
    const there = new Map(staysOf(rows).map((s) => [s.id, s]));
    const good = old.filter((s) => {
      const saved = there.get(s.id);
      return saved && saved.first !== null && saved.total === s.total && saved.paid === s.paid && saved.day === localTime(s.checked_out_at, hotel.timezone).slice(0, 10);
    });
    done.kept = old.length - good.length;
    // Rows from before the amounts and references were written get them while the app still knows them:
    // "Cash, UPI" becomes "Cash 200, UPI 300".
    const fill = good.flatMap((s) => {
      const { first, by, refs: had, rows: n } = there.get(s.id);
      const missing = refs ? newRefs(s.refs, had.join(', ')) : '';
      return [
        ...(n === 1 && by.includes(', ') && !/\d/.test(by) ? [{ range: `N${first + 2}`, values: [[waysText(s.ways)]] }] : []),
        ...(missing ? [{ range: `P${first + 2}`, values: [[[String(rows[first][15] ?? ''), missing].filter(Boolean).join(', ')]] }] : []),
      ];
    });
    if (fill.length) await fillSheet(hotel.sheet, fill);
    for (let i = 0; i < good.length; i += 200) {
      const ids = good.slice(i, i + 200).map((s) => s.id);
      done.stays += await transaction(async (db) => {
        // Locked and looked at once more: a bill that changed since then stays. So does everything if the sheet was changed.
        await db.query('SELECT 1 FROM stays WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [ids]);
        const { rows: still } = await db.query(
          `SELECT s.id ${OLD} AND s.id = ANY($3::int[]) AND EXISTS (SELECT 1 FROM hotels WHERE id = $1 AND history_sheet_id = $4 AND keep_records = $5)`,
          [hotelId, age(hotel.keep), ids, hotel.sheet, hotel.keep],
        );
        return (await db.query('DELETE FROM stays WHERE id = ANY($1::int[])', [still.map((s) => s.id)])).rowCount;
      });
    }
  }
  await query('DELETE FROM activity_log WHERE hotel_id = $1 AND stay_id IS NULL AND in_sheet AND created_at < now() - $2::interval', [hotelId, age(hotel.keep)]);
  if (done.stays) {
    await record({ hotelId, area: 'settings', action: 'Old records deleted', detail: `${done.stays} ${done.stays === 1 ? 'stay' : 'stays'} older than ${KEEP[hotel.keep]}. They are in the Google Sheet.` });
  }
  last.set(hotelId, { ...done, at: new Date() });
}

/** Never throws: the error is shown in Settings. */
export function cleanUp(hotelId) {
  if (!busy.has(hotelId)) {
    busy.set(hotelId, run(hotelId).catch((err) => {
      last.set(hotelId, { error: err.message, at: new Date() });
      console.error(`[old records] hotel ${hotelId}:`, err.message);
    }).finally(() => busy.delete(hotelId)));
  }
  return busy.get(hotelId);
}

export async function cleanUpAll() {
  const { rows } = await query("SELECT id FROM hotels WHERE history_sheet_id <> '' AND keep_records <> ''");
  for (const { id } of rows) await cleanUp(id);
}

export async function keepState(hotelId) {
  const { rows: [h] } = await query("SELECT keep_records AS keep, history_sheet_id <> '' AS sheet FROM hotels WHERE id = $1", [hotelId]);
  const old = {};
  for (const k of Object.keys(KEEP).filter(Boolean)) old[k] = h.sheet ? (await query(`SELECT count(*)::int AS n ${OLD}`, [hotelId, age(k)])).rows[0].n : 0;
  return { ...h, old, last: last.get(hotelId) ?? null };
}

export async function setKeep(hotelId, keep) {
  await busy.get(hotelId);
  await query('UPDATE hotels SET keep_records = $2 WHERE id = $1', [hotelId, keep]);
  last.delete(hotelId);
  await cleanUp(hotelId);
}
