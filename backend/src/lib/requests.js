// Service requests are shared by the guest's quick buttons, the autopilot
// (which turns "please send 2 towels" into a request by itself), department
// task screens and the housekeeping board.
import { query, transaction } from '../db/pool.js';
import { broadcastMessage, saveMessage } from './chat.js';
import { emitOps, emitTo, emitToStay } from './realtime.js';
import { DEPARTMENT_FOR_TYPE } from './departments.js';
import { REQUEST_LABELS, STATUS_LABELS } from './requestTypes.js';
import { giveRoomTo, markRoomDirty } from './housekeeping.js';
import { firstName, housekeepingSetup, MANUAL, onDuty } from './duty.js';
import { HttpError } from './errors.js';
import { record } from './history.js';

export const REQUEST_COLUMNS = `q.id, q.stay_id, q.type, q.department, q.details, q.status, q.assigned_to,
  q.accepted_at, q.assign_note, q.decline_note, q.declined_by, q.hk_late_at, q.escalated_at, q.alert_level, q.created_at, q.updated_at`;

const REQUEST_SELECT = `
  SELECT ${REQUEST_COLUMNS}, r.number AS room_number, r.floor, s.room_id, s.guest_name, a.name AS assigned_name
    FROM requests q
    JOIN stays s ON s.id = q.stay_id
    JOIN rooms r ON r.id = s.room_id
    LEFT JOIN staff a ON a.id = q.assigned_to`;

// A housekeeper sees their own jobs. In auto also the free ones, and what colleagues have accepted.
export const HOUSEKEEPER_SEES = (me) => `(q.assigned_to = ${me} OR (NOT ${MANUAL} AND (q.assigned_to IS NULL OR q.status <> 'open')))`;

export async function getRequest(hotelId, requestId) {
  const { rows: [row] } = await query(`${REQUEST_SELECT} WHERE q.id = $1 AND q.hotel_id = $2`, [requestId, hotelId]);
  return row ?? null;
}

export async function listRequests(hotelId, { status = null, department = null, user = null } = {}) {
  const { rows } = await query(
    `${REQUEST_SELECT}
      JOIN hotels h ON h.id = q.hotel_id
      WHERE q.hotel_id = $1
        AND ($2::text IS NULL OR q.status = $2 OR ($2 = 'late' AND (q.escalated_at IS NOT NULL OR ($5 AND q.hk_late_at IS NOT NULL)) AND s.active AND q.status IN ('open', 'in_progress')))
        AND ($3::text IS NULL OR q.department = $3)
        AND ($4::int IS NULL OR ${HOUSEKEEPER_SEES('$4')})
      ORDER BY (q.escalated_at IS NOT NULL AND q.status IN ('open', 'in_progress')) DESC, q.id DESC LIMIT 200`,
    [hotelId, status, department, user?.role === 'housekeeping' ? user.id : null, user?.role === 'hk_manager'],
  );
  return rows;
}

// guestMessageId: when the request comes from a chat message the guest already
// sent, link that message instead of posting a second one.
export async function createRequest({ hotelId, stayId, type, details = '', guestMessageId = null }) {
  const department = DEPARTMENT_FOR_TYPE[type];
  const { requestId, message } = await transaction(async (db) => {
    const { rows: [request] } = await db.query(
      'INSERT INTO requests (hotel_id, stay_id, type, department, details) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [hotelId, stayId, type, department, details],
    );
    let message = null;
    if (guestMessageId) {
      await db.query('UPDATE messages SET request_id = $1 WHERE id = $2', [request.id, guestMessageId]);
    } else {
      const body = details ? `${REQUEST_LABELS[type]} request: ${details}` : `${REQUEST_LABELS[type]} request`;
      message = await saveMessage({ db, stayId, sender: 'guest', body, requestId: request.id });
    }
    await record({ db, hotelId, stayId, byGuest: true, action: `${REQUEST_LABELS[type]} request`, detail: details });
    return { requestId: request.id, message };
  });

  if (message) broadcastMessage(hotelId, message);
  const request = await getRequest(hotelId, requestId);
  await ringRequest(hotelId, request);

  // Room cleaning also puts the room at the top of the housekeeping board.
  if (type === 'housekeeping') {
    const { rows: [stay] } = await query('SELECT room_id FROM stays WHERE id = $1', [stayId]);
    if (stay) await markRoomDirty(hotelId, stay.room_id, { priority: true, note: details || 'Guest asked for cleaning', quiet: true });
  }
  return request;
}

/**
 * Rings the people who should take a new (or handed back) request. Housekeeping in auto: everybody on
 * duty, first to accept takes it. In manual: only the manager; the front desk just sees its list change.
 */
export async function ringRequest(hotelId, request) {
  if (request.department !== 'housekeeping') return emitOps(hotelId, request.department, 'request:new', request);
  if ((await housekeepingSetup(hotelId)).manual) {
    emitTo(hotelId, { managers: true }, 'request:new', request);
    return emitTo(hotelId, { desk: true }, 'request:updated', request);
  }
  const staffIds = (await onDuty(hotelId)).filter((staffId) => !request.declined_by.includes(staffId));
  emitTo(hotelId, { desk: true, staffIds }, 'request:new', request);
  return emitTo(hotelId, { managers: true }, 'request:updated', request);
}

const DONE_WORD = { open: 'opened again', in_progress: 'accepted', done: 'done', cancelled: 'cancelled' };

/**
 * Changes a request's status, tells the guest in their chat, and pushes the
 * update to the front desk and the department. Accepting ("in_progress")
 * assigns the request to the staff member who accepted it.
 */
export async function setRequestStatus(hotelId, requestId, status, { staffId = null, unlessTaken = false } = {}) {
  const { rows: [updated] } = await query(
    `UPDATE requests SET status = $3, updated_at = now(), escalated_at = NULL, alert_level = 0, alerted_at = NULL,
       hk_late_at = NULL, step_at = now(),
       decline_note = CASE WHEN $3 = 'open' THEN '' ELSE decline_note END,
       declined_by = CASE WHEN $3 = 'open' THEN '{}' ELSE declined_by END,
       assign_note = CASE WHEN $3 = 'open' THEN '' ELSE assign_note END,
       assigned_to = CASE WHEN $3 = 'in_progress' AND $4::int IS NOT NULL THEN $4
                          WHEN department <> 'housekeeping' THEN assigned_to
                          WHEN $3 = 'open' THEN NULL
                          WHEN $3 = 'done' THEN COALESCE(assigned_to, (SELECT id FROM staff WHERE id = $4 AND role = 'housekeeping'))
                          ELSE assigned_to END,
       accepted_at = CASE WHEN $3 = 'in_progress' AND accepted_at IS NULL THEN now() WHEN $3 = 'open' THEN NULL ELSE accepted_at END
     WHERE id = $1 AND hotel_id = $2 AND status <> $3 AND (NOT $5 OR assigned_to IS NULL OR assigned_to = $4)
     RETURNING id`,
    [requestId, hotelId, status, staffId, unlessTaken],
  );
  const request = await getRequest(hotelId, requestId);
  if (!request) throw new HttpError(404, 'Request not found');
  if (!updated) { // already in that status, or a colleague was faster
    if (unlessTaken && request.assigned_to && request.assigned_to !== staffId) throw new HttpError(409, `${request.assigned_name} already has this job`);
    return request;
  }
  await record({ hotelId, stayId: request.stay_id, staffId, action: `${REQUEST_LABELS[request.type]} request ${DONE_WORD[status]}`, detail: request.details });

  const message = await saveMessage({
    stayId: request.stay_id,
    sender: 'system',
    staffId,
    body: `${await whoComes(hotelId, request)}Your ${REQUEST_LABELS[request.type].toLowerCase()} request is ${STATUS_LABELS[status]}.`,
    requestId: request.id,
  });
  broadcastMessage(hotelId, message);
  emitOps(hotelId, request.department, 'request:updated', request);
  // The guest's copy leaves out the notes between staff.
  const { id, stay_id, type, details, created_at, updated_at } = request;
  emitToStay(stay_id, 'request:updated', { id, stay_id, type, details, status, created_at, updated_at });
  if (status === 'open' && request.department === 'housekeeping') await ringRequest(hotelId, request);
  // Whoever takes a cleaning request also gets the room.
  if (status === 'in_progress' && request.type === 'housekeeping') await giveRoomTo(hotelId, request.room_id, request.assigned_to);
  return request;
}

// "Ravi is coming. " when a housekeeper accepted it and the hotel shows names.
async function whoComes(hotelId, request) {
  if (request.status !== 'in_progress' || request.department !== 'housekeeping' || !request.assigned_to) return '';
  if (!(await housekeepingSetup(hotelId)).showName) return '';
  const { rows: [hk] } = await query("SELECT name FROM staff WHERE id = $1 AND role IN ('housekeeping', 'hk_manager')", [request.assigned_to]);
  return hk ? `${firstName(hk.name)} is coming. ` : '';
}

// The housekeeper started on the room, so the guest's cleaning request is accepted as well.
export async function acceptCleaningRequests(hotelId, roomId, staffId) {
  for (const { id } of await openCleaningRequests(hotelId, roomId, ['open'])) await setRequestStatus(hotelId, id, 'in_progress', { staffId });
}

async function openCleaningRequests(hotelId, roomId, statuses) {
  const { rows } = await query(
    `SELECT q.id FROM requests q JOIN stays s ON s.id = q.stay_id
      WHERE q.hotel_id = $1 AND s.room_id = $2 AND s.active AND q.type = 'housekeeping' AND q.status = ANY($3)`,
    [hotelId, roomId, statuses],
  );
  return rows;
}

// When housekeeping marks a room clean, the guest's open cleaning requests are done too.
export async function completeCleaningRequests(hotelId, roomId, staffId = null) {
  for (const { id } of await openCleaningRequests(hotelId, roomId, ['open', 'in_progress'])) await setRequestStatus(hotelId, id, 'done', { staffId });
}
