// Guest data housekeeping. Runs at most once a minute, and only after a change (lib/wake.js):
//  1. Copies new or changed guests (name, phone, room, hotel) to Signmozo's
//     Google Sheet. A row that fails is retried on the next run, so nothing
//     is lost while Google or the network is down.
//  2. Deletes each guest's chat CHAT_KEEP_HOURS (default 24) after checkout.
//     Chats are temporary.
//  3. Writes finished stays to each hotel's own Google Sheet (historySheet.js).
//  4. Every CLEANUP_MS (default 6 hours): clears what is no longer needed (cleanup.js).
import { query } from '../db/pool.js';
import { appendRows, googleReady, sheetsEnabled } from '../lib/googleSheets.js';
import { cleanUpAll, tidy } from './cleanup.js';
import { historyRetry, saveAllHistory } from './historySheet.js';
import { startJob } from '../lib/wake.js';

const TEST_MS = Number(process.env.RETENTION_CHECK_MS || 0); // set only by the tests
export const CHAT_KEEP_HOURS = Math.min(Math.max(Number(process.env.CHAT_KEEP_HOURS ?? 24), 1), 24 * 365);
const CLEANUP_MS = Number(process.env.CLEANUP_MS || 6 * 60 * 60_000);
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

/** Milliseconds until the next chat has to be deleted, or null. */
async function nextChat() {
  const { rows: [{ ms }] } = await query(
    `SELECT extract(epoch FROM min(checked_out_at) + make_interval(hours => $1) - now()) * 1000 AS ms
       FROM stays WHERE NOT active AND chat_deleted_at IS NULL`,
    [CHAT_KEEP_HOURS],
  );
  return ms === null ? Infinity : (Number(ms) > 0 ? Math.ceil(Number(ms)) + 500 : 0);
}

export function startRetentionJob() {
  if (sheetsEnabled) console.log('[backup] guests are copied to the Google Sheet');
  let cleanAt = 0;
  return startJob('guest data', async () => {
    let next = Infinity;
    const step = async (name, fn, retryMs = 60_000) => {
      try { return await fn(); } catch (err) { console.error(`[${name}]`, err.message); next = Math.min(next, retryMs); return null; }
    };
    if (await step('backup', backUpGuests) === BATCH) next = 0; // more are waiting
    await step('chat cleanup', deleteOldChats);
    if (googleReady) {
      await step('history sheet', saveAllHistory);
      next = Math.min(next, historyRetry());
    }
    if (Date.now() >= cleanAt) {
      cleanAt = Date.now() + CLEANUP_MS;
      await step('clean-up', tidy);
      if (googleReady) await step('old records', cleanUpAll);
    }
    return Math.min(next, cleanAt - Date.now(), await nextChat());
  }, { gapMs: TEST_MS || 60_000, maxMs: TEST_MS || CLEANUP_MS });
}
