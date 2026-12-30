// Guest data housekeeping, every RETENTION_CHECK_MS (default 1 minute):
//  1. Copies new or changed guests (name, phone, room, hotel) to Signmozo's
//     Google Sheet. A row that fails is retried on the next run, so nothing
//     is lost while Google or the network is down.
//  2. Deletes each guest's chat CHAT_KEEP_HOURS (default 24) after checkout.
//     Chats are temporary.
//  3. Writes finished stays to each hotel's own Google Sheet (historySheet.js).
//  4. Every CLEANUP_MS (default 1 hour): clears what is no longer needed (cleanup.js).
import { query } from '../db/pool.js';
import { appendRows, googleReady, sheetsEnabled } from '../lib/googleSheets.js';
import { cleanUpAll, tidy } from './cleanup.js';
import { saveAllHistory } from './historySheet.js';

const INTERVAL_MS = Number(process.env.RETENTION_CHECK_MS || 60_000);
export const CHAT_KEEP_HOURS = Math.min(Math.max(Number(process.env.CHAT_KEEP_HOURS ?? 24), 1), 24 * 365);
const CLEANUP_MS = Number(process.env.CLEANUP_MS || 60 * 60_000);
const BATCH = 200;

export const backupStatus = { enabled: sheetsEnabled, lastSuccessAt: null, lastError: '', lastErrorAt: null };

const HEADER = ['Checked in', 'Hotel', 'Room', 'Guest name', 'Phone', 'Guest ID', 'Stay no.', 'Saved at'];
const fmt = (d, tz) => new Intl.DateTimeFormat('en-IN', {
  timeZone: tz, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(d);

export async function backUpGuests() {
  if (!sheetsEnabled) return 0;
  const { rows } = await query(
    `SELECT s.id, s.guest_name, s.guest_phone, s.guest_login, s.checked_in_at, r.number AS room, h.name AS hotel, h.timezone
       FROM stays s JOIN rooms r ON r.id = s.room_id JOIN hotels h ON h.id = s.hotel_id
      WHERE s.backed_up_at IS NULL ORDER BY s.id LIMIT ${BATCH}`,
  );
  if (!rows.length) return 0;
  const now = new Date();
  try {
    await appendRows(HEADER, rows.map((s) => [
      fmt(s.checked_in_at, s.timezone), s.hotel, s.room, s.guest_name, s.guest_phone, s.guest_login, String(s.id), fmt(now, s.timezone),
    ]));
  } catch (err) {
    Object.assign(backupStatus, { lastError: err.message, lastErrorAt: new Date() });
    throw err;
  }
  await query('UPDATE stays SET backed_up_at = now() WHERE id = ANY($1::int[]) AND backed_up_at IS NULL', [rows.map((s) => s.id)]);
  Object.assign(backupStatus, { lastSuccessAt: new Date(), lastError: '' });
  return rows.length;
}

export async function deleteOldChats() {
  const { rows } = await query(
    `WITH due AS (
       SELECT id FROM stays
        WHERE NOT active AND chat_deleted_at IS NULL
          AND checked_out_at < now() - make_interval(hours => $1)
        LIMIT 500
     ), gone AS (
       DELETE FROM messages m USING due WHERE m.stay_id = due.id RETURNING m.id
     )
     UPDATE stays s SET chat_deleted_at = now() FROM due WHERE s.id = due.id
     RETURNING (SELECT count(*) FROM gone)::int AS messages`,
    [CHAT_KEEP_HOURS],
  );
  return { stays: rows.length, messages: rows[0]?.messages ?? 0 };
}

export function startRetentionJob() {
  if (sheetsEnabled) console.log('[backup] guests are copied to the Google Sheet');
  let running = false;
  let cleanAt = 0;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await backUpGuests().catch((err) => console.error('[backup]', err.message));
      await deleteOldChats().catch((err) => console.error('[chat cleanup]', err.message));
      if (googleReady) await saveAllHistory().catch((err) => console.error('[history sheet]', err.message));
      if (Date.now() >= cleanAt) {
        cleanAt = Date.now() + CLEANUP_MS;
        await tidy().catch((err) => console.error('[clean-up]', err.message));
        if (googleReady) await cleanUpAll().catch((err) => console.error('[old records]', err.message));
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(run, INTERVAL_MS);
  timer.unref();
  setTimeout(run, 5_000).unref();
  return timer;
}
