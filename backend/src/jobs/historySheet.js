// Every stay that has checked out is written to the hotel's own Google Sheet (Settings), one row
// per stay. If the bill changes after that, a second row holds only the difference, so adding
// up a column stays right. A row that fails is tried again, so nothing is lost while Google is down.
import { query } from '../db/pool.js';
import { BILL_TOTALS } from '../lib/billing-sql.js';
import { appendTo } from '../lib/googleSheets.js';

const BATCH = 100;
const RETRY_MS = Number(process.env.HISTORY_RETRY_MS || 5 * 60_000);
export const HISTORY_HEADER = ['Checked in', 'Checked out', 'Room', 'Guest name', 'Phone', 'Stay no.', 'Items', 'Items total', 'Discount', 'GST',
  'Bill total', 'Paid', 'Still due', 'Paid by', 'Status'];
const HOW = { upi: 'UPI', cash: 'Cash', card: 'Card', advance: 'Advance', other: 'Other' };

// stays.sheet_saved is the bill as the sheet has it (NULL = not there yet).
const NOW = "jsonb_build_object('items', t.items, 'discount', t.discount, 'gst', t.gst, 'total', t.total, 'paid', t.paid)";
const PENDING = `FROM stays s ${BILL_TOTALS}
  WHERE s.hotel_id = $1 AND NOT s.active
    AND (s.sheet_saved IS NULL OR (s.checked_out_at > now() - interval '90 days' AND s.sheet_saved <> ${NOW}))`;

const busy = new Map(); // hotel id -> the save that is running
const errors = new Map(); // hotel id -> { message, at }

const localTime = (d, timeZone) => d.toLocaleString('sv-SE', { timeZone }).slice(0, 16);

function rowOf(s, timezone) {
  const old = s.sheet_saved;
  const part = (key) => (s.now[key] - (old?.[key] ?? 0)) / 100;
  const due = s.now.total - s.now.paid;
  return [
    localTime(s.checked_in_at, timezone), localTime(s.checked_out_at, timezone), s.room, s.guest_name, s.guest_phone, s.id,
    old ? 'Bill changed after check-out' : (s.lines ?? 'Nothing on the bill').slice(0, 5000),
    part('items'), part('discount'), part('gst'), part('total'), part('paid'), (due - (old ? old.total - old.paid : 0)) / 100,
    (s.methods ?? []).map((m) => HOW[m]).join(', '),
    due > 0 ? 'Due' : due < 0 ? 'Paid too much' : s.now.total ? 'Paid' : 'No bill',
  ];
}

async function save(hotelId) {
  for (;;) {
    const { rows: [hotel] } = await query('SELECT history_sheet_id AS sheet, timezone FROM hotels WHERE id = $1', [hotelId]);
    if (!hotel?.sheet) return;
    const { rows: stays } = await query(
      `SELECT s.id, s.guest_name, s.guest_phone, s.checked_in_at, s.checked_out_at, s.sheet_saved, ${NOW} AS now,
              (SELECT number FROM rooms r WHERE r.id = s.room_id) AS room,
              (SELECT string_agg(c.description, '; ' ORDER BY c.id) FROM charges c WHERE c.stay_id = s.id AND c.voided_at IS NULL) AS lines,
              (SELECT array_agg(DISTINCT p.method) FROM payments p WHERE p.stay_id = s.id AND p.status = 'confirmed') AS methods
         ${PENDING} ORDER BY s.checked_out_at, s.id LIMIT ${BATCH}`,
      [hotelId],
    );
    if (!stays.length) return;
    await appendTo(hotel.sheet, HISTORY_HEADER, stays.map((s) => rowOf(s, hotel.timezone)));
    await query(
      `UPDATE stays s SET sheet_saved = x.saved FROM unnest($1::int[], $2::jsonb[]) AS x(id, saved)
        WHERE s.id = x.id AND EXISTS (SELECT 1 FROM hotels WHERE id = $3 AND history_sheet_id = $4)`,
      [stays.map((s) => s.id), stays.map((s) => JSON.stringify(s.now)), hotelId, hotel.sheet],
    );
  }
}

/** Writes what is missing in one hotel's sheet. Never throws: the error is shown in Settings. */
export function saveHotelHistory(hotelId) {
  if (!busy.has(hotelId)) {
    busy.set(hotelId, save(hotelId)
      .then(() => errors.delete(hotelId))
      .catch((err) => {
        errors.set(hotelId, { message: err.message, at: Date.now() });
        console.error(`[history sheet] hotel ${hotelId}:`, err.message);
      })
      .finally(() => busy.delete(hotelId)));
  }
  return busy.get(hotelId);
}

/** Every hotel with a sheet; one that just failed waits 5 minutes. */
export async function saveAllHistory(retryMs = RETRY_MS) {
  const { rows } = await query("SELECT id FROM hotels WHERE history_sheet_id <> ''");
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
     UPDATE stays SET sheet_saved = NULL WHERE hotel_id = (SELECT id FROM changed) AND sheet_saved IS NOT NULL`,
    [hotelId, sheet],
  );
  errors.delete(hotelId);
}
