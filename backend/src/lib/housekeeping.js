// Room cleaning status: dirty -> cleaning -> (inspect) -> ready.
// Rooms that need cleaning are given to a housekeeper automatically:
// someone on duty who looks after that floor, otherwise whoever has the fewest jobs.
// In manual mode (lib/duty.js) the housekeeping manager gives out the rooms instead.
import { query } from '../db/pool.js';
import { emitOps, emitTo } from './realtime.js';
import { acceptCleaningRequests, completeCleaningRequests } from './requests.js';
import { housekeepingSetup, pickHousekeeper } from './duty.js';

export const HK_STATUSES = ['dirty', 'cleaning', 'inspect', 'ready'];

export const ROOM_HK_COLUMNS = `r.id, r.number, r.floor, r.hk_status, r.hk_priority, r.hk_note, r.hk_assigned_to,
  r.hk_updated_at, r.hk_decline_note, r.hk_declined_by, r.dnd, hs.name AS hk_assigned_name, (s.id IS NOT NULL) AS occupied`;

const ROOM_HK_FROM = `rooms r
  LEFT JOIN staff hs ON hs.id = r.hk_assigned_to
  LEFT JOIN stays s ON s.room_id = r.id AND s.active`;

// 105 -> "1", 1203 -> "12", "LT-1" -> ""
export const floorOf = (number) => (/^\d{3,}$/.test(number) ? number.slice(0, -2) : '');

export async function getHkRoom(hotelId, roomId) {
  const { rows: [room] } = await query(
    `SELECT ${ROOM_HK_COLUMNS} FROM ${ROOM_HK_FROM} WHERE r.id = $1 AND r.hotel_id = $2`, [roomId, hotelId],
  );
  return room ?? null;
}

export async function listHkRooms(hotelId) {
  const { rows } = await query(
    `SELECT ${ROOM_HK_COLUMNS} FROM ${ROOM_HK_FROM} WHERE r.hotel_id = $1
      ORDER BY r.hk_priority DESC, length(r.number), r.number`,
    [hotelId],
  );
  return rows;
}

export async function broadcastRoom(hotelId, roomId) {
  const room = await getHkRoom(hotelId, roomId);
  if (room) emitOps(hotelId, 'housekeeping', 'room:updated', room);
  return room;
}

/**
 * Marks a room as needing cleaning. Auto: it goes to a housekeeper on duty if it has none.
 * Manual: it waits for the manager. priority: guest asked for it / check-out (top of the list).
 * quiet: the caller already rang somebody about it.
 */
export async function markRoomDirty(hotelId, roomId, { priority = false, note = '', quiet = false } = {}) {
  const { rows: [room] } = await query(
    `SELECT r.id, r.number, r.floor, r.hk_status, r.hk_assigned_to, (st.active AND st.role = 'housekeeping' AND (st.duty = 'on' OR r.hk_status = 'cleaning')) AS assignee_ok
       FROM rooms r LEFT JOIN staff st ON st.id = r.hk_assigned_to
      WHERE r.id = $1 AND r.hotel_id = $2`,
    [roomId, hotelId],
  );
  if (!room) return null;
  const { manual } = await housekeepingSetup(hotelId);
  // In manual a clean room is a new job, so the manager chooses again.
  const keep = room.assignee_ok && (!manual || ['dirty', 'cleaning'].includes(room.hk_status));
  const assignee = keep ? room.hk_assigned_to : manual ? null : await pickHousekeeper(hotelId, room.floor ?? '', { floorFirst: true });
  await query(
    `UPDATE rooms SET
       hk_status = CASE WHEN hk_status = 'cleaning' THEN 'cleaning' ELSE 'dirty' END,
       hk_priority = hk_priority OR $3,
       hk_note = CASE WHEN $4 = '' THEN hk_note ELSE $4 END,
       hk_assigned_to = $5, hk_decline_note = '', hk_declined_by = '{}',
       hk_updated_at = now()
     WHERE id = $1 AND hotel_id = $2`,
    [roomId, hotelId, priority, note, assignee],
  );
  if (priority && !quiet && room.hk_status !== 'cleaning') {
    if (assignee) alertHk(hotelId, { staffIds: [assignee] }, `Clean room ${room.number}`, note || 'Priority cleaning');
    else if (manual) alertHk(hotelId, { managers: true }, `Room ${room.number} needs a housekeeper`, note || 'Priority cleaning');
  }
  return broadcastRoom(hotelId, roomId);
}

/** Rings housekeeping people (never the front desk). The clients show the text as it is. */
export const alertHk = (hotelId, to, title, body) => emitTo(hotelId, to, 'hk:alert', { title, body });

/** The room follows the person who has the guest's cleaning request. */
export async function giveRoomTo(hotelId, roomId, staffId) {
  const { rowCount } = await query(
    `UPDATE rooms SET hk_assigned_to = $3, hk_decline_note = '', hk_updated_at = now()
      WHERE id = $1 AND hotel_id = $2 AND hk_status IN ('dirty', 'cleaning') AND hk_assigned_to IS DISTINCT FROM $3
        AND EXISTS (SELECT 1 FROM staff WHERE id = $3 AND role = 'housekeeping')`,
    [roomId, hotelId, staffId],
  );
  if (rowCount) await broadcastRoom(hotelId, roomId);
}

// When a housekeeper leaves (account disabled / role changed), their unfinished
// rooms go to the other housekeepers straight away (in manual: back to the manager).
export async function reassignRoomsOf(hotelId, staffId) {
  const { rows } = await query(
    `UPDATE rooms SET hk_assigned_to = NULL WHERE hotel_id = $1 AND hk_assigned_to = $2 RETURNING id, floor, hk_status`,
    [hotelId, staffId],
  );
  const { manual } = await housekeepingSetup(hotelId);
  for (const room of rows) {
    if (room.hk_status !== 'ready' && !manual) {
      const next = await pickHousekeeper(hotelId, room.floor ?? '', { floorFirst: true });
      if (next) await query('UPDATE rooms SET hk_assigned_to = $2 WHERE id = $1', [room.id, next]);
    }
    await broadcastRoom(hotelId, room.id);
  }
  return rows.length;
}

// Housekeeper starts cleaning: the room becomes theirs if nobody had it.
export async function startCleaning(hotelId, roomId, staffId) {
  const { rows: [room] } = await query(
    `UPDATE rooms SET hk_status = 'cleaning', hk_assigned_to = COALESCE(hk_assigned_to, $3), hk_updated_at = now(), hk_started_at = now()
      WHERE id = $1 AND hotel_id = $2 RETURNING hk_assigned_to`,
    [roomId, hotelId, staffId],
  );
  const updated = await broadcastRoom(hotelId, roomId);
  await acceptCleaningRequests(hotelId, roomId, staffId ?? room?.hk_assigned_to ?? null);
  return updated;
}

/**
 * Cleaning finished. If the hotel wants rooms inspected (always in manual mode), the room
 * waits for a check ("inspect"); otherwise (or when inspected) it is ready for guests.
 * The guest's open cleaning requests are completed and they're told in chat.
 */
export async function completeRoomCleaning(hotelId, roomId, { inspected = false, staffId = null } = {}) {
  const { requireInspection, manual } = await housekeepingSetup(hotelId);
  const next = (requireInspection || manual) && !inspected ? 'inspect' : 'ready';
  // One line for the daily report, unless this is only the check afterwards.
  await query(
    `INSERT INTO hk_cleanings (hotel_id, room_id, staff_id, started_at)
     SELECT r.hotel_id, r.id, COALESCE((SELECT id FROM staff WHERE id = $3 AND role = 'housekeeping'), r.hk_assigned_to),
            CASE WHEN r.hk_status = 'cleaning' THEN r.hk_started_at END
       FROM rooms r WHERE r.id = $1 AND r.hotel_id = $2 AND r.hk_status IN ('dirty', 'cleaning')`,
    [roomId, hotelId, staffId],
  );
  const { rows: [before] } = await query('SELECT hk_status FROM rooms WHERE id = $1 AND hotel_id = $2', [roomId, hotelId]);
  await query(
    `UPDATE rooms SET hk_status = $3, hk_priority = false, hk_note = '', hk_decline_note = '', hk_declined_by = '{}', hk_updated_at = now()
      WHERE id = $1 AND hotel_id = $2`,
    [roomId, hotelId, next],
  );
  const room = await broadcastRoom(hotelId, roomId);
  if (next === 'inspect' && before?.hk_status !== 'inspect') alertHk(hotelId, { managers: true }, `Check room ${room.number}`, `${room.hk_assigned_name ?? 'Housekeeping'} finished cleaning it`);
  await completeCleaningRequests(hotelId, roomId, staffId);
  return room;
}

/** The check found something: back to the same housekeeper, with a note. */
export async function sendRoomBack(hotelId, roomId, note) {
  const room = await markRoomBack(hotelId, roomId, note);
  if (room.hk_assigned_to) alertHk(hotelId, { staffIds: [room.hk_assigned_to] }, `Room ${room.number}: please clean again`, note || 'The check found something');
  else alertHk(hotelId, { managers: true }, `Room ${room.number} needs a housekeeper`, note || 'It has to be cleaned again');
  return room;
}
async function markRoomBack(hotelId, roomId, note) {
  await query(
    `UPDATE rooms r SET hk_status = 'dirty', hk_priority = true, hk_note = $3, hk_updated_at = now(),
       hk_assigned_to = (SELECT id FROM staff st WHERE st.id = r.hk_assigned_to AND st.active AND st.role = 'housekeeping' AND st.duty = 'on')
      WHERE r.id = $1 AND r.hotel_id = $2`,
    [roomId, hotelId, note],
  );
  return broadcastRoom(hotelId, roomId);
}

// Morning round: every occupied room (not on do-not-disturb) gets daily cleaning.
export async function markDailyCleaning(hotelId) {
  const { rows } = await query(
    `SELECT r.id FROM rooms r JOIN stays s ON s.room_id = r.id AND s.active
      WHERE r.hotel_id = $1 AND NOT r.dnd AND r.hk_status = 'ready'`,
    [hotelId],
  );
  for (const { id } of rows) await markRoomDirty(hotelId, id);
  if (rows.length && (await housekeepingSetup(hotelId)).manual) alertHk(hotelId, { managers: true }, 'Daily round started', `${rows.length} rooms to give out`);
  return rows.length;
}
