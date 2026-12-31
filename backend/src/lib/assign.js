// Giving housekeeping jobs to people: by the manager or front desk, or by the app when nobody did.
// A guest's cleaning request and its room are one job, so they always go to the same person.
import { query } from '../db/pool.js';
import { DEPARTMENT_LABELS, departmentOf } from './departments.js';
import { emitOps, emitTo } from './realtime.js';
import { HttpError, notFound } from './errors.js';
import { record } from './history.js';
import { REQUEST_LABELS } from './requestTypes.js';
import { firstName, housekeepingSetup, listHousekeepers, MANUAL, pickHousekeeper } from './duty.js';
import { alertHk, broadcastRoom } from './housekeeping.js';
import { HOTEL_ACTIVE } from './subscription.js';
import { getRequest, ringRequest } from './requests.js';

export const STEP_MINUTES = 3; // for the manager to give a job out, and for the housekeeper to accept it

const roomsText = (numbers) => (numbers.length === 1 ? `Room ${numbers[0]}` : `Rooms ${numbers.join(', ')}`);

/**
 * Gives requests and/or rooms to one housekeeper on duty and rings only that person.
 * by = the staff member who chose, or null when the app did (then it only takes jobs that are still free).
 */
export async function assignJobs(hotelId, { by = null, staffId, requestIds = [], roomIds = [], note = '' }) {
  const { rows: [person] } = await query(
    "SELECT id, name, duty FROM staff WHERE id = $1 AND hotel_id = $2 AND role = 'housekeeping' AND active", [staffId, hotelId],
  );
  if (!person) throw notFound('Housekeeper not found');
  if (person.duty !== 'on') throw new HttpError(409, `${person.name} is ${person.duty === 'break' ? 'on a break' : 'off duty'}`);

  // The guest's cleaning requests of the chosen rooms, and the rooms of the chosen cleaning requests.
  const { rows: found } = await query(
    `SELECT q.id, q.type, q.assigned_to, q.status, s.room_id FROM requests q JOIN stays s ON s.id = q.stay_id
      WHERE q.hotel_id = $1 AND q.department = 'housekeeping' AND q.status IN ('open', 'in_progress') AND s.active
        AND (q.id = ANY($2) OR (q.type = 'housekeeping' AND s.room_id = ANY($3)))`,
    [hotelId, requestIds, roomIds],
  );
  const requestRooms = found.filter((q) => q.type === 'housekeeping').map((q) => q.room_id);
  const { rows: rooms } = await query(
    `SELECT id, number, hk_status, hk_assigned_to FROM rooms
      WHERE hotel_id = $1 AND ((id = ANY($2) AND hk_status <> 'inspect') OR (id = ANY($3) AND hk_status IN ('dirty', 'cleaning')))
      ORDER BY length(number), number`,
    [hotelId, roomIds, requestRooms],
  );
  if (!found.length && !rooms.length) throw new HttpError(409, 'This job is already finished');

  const before = new Set();
  const given = [];
  for (const q of found) {
    if (q.assigned_to === staffId && q.status === 'in_progress') continue; // they are already on it
    const { rowCount } = await query(
      `UPDATE requests SET assigned_to = $2, assign_note = $3, decline_note = '', step_at = now(), hk_late_at = NULL, accepted_at = NULL,
         updated_at = CASE WHEN status = 'in_progress' THEN now() ELSE updated_at END,
         escalated_at = CASE WHEN status = 'in_progress' THEN NULL ELSE escalated_at END,
         alert_level = CASE WHEN status = 'in_progress' THEN 0 ELSE alert_level END,
         alerted_at = CASE WHEN status = 'in_progress' THEN NULL ELSE alerted_at END,
         status = 'open'
       WHERE id = $1 AND status IN ('open', 'in_progress') AND ($4 OR assigned_to IS NULL)`,
      [q.id, staffId, note, by !== null],
    );
    if (!rowCount) continue;
    if (q.assigned_to && q.assigned_to !== staffId) before.add(q.assigned_to);
    const request = await getRequest(hotelId, q.id);
    given.push(request);
    await record({
      hotelId, stayId: request.stay_id, staffId: by, action: `Given to ${person.name}${by ? '' : ' by the app'}`,
      detail: [REQUEST_LABELS[request.type], request.details, note && `note: ${note}`].filter(Boolean).join(', '),
    });
    emitOps(hotelId, 'housekeeping', 'request:updated', request);
    emitTo(hotelId, { staffIds: [staffId] }, 'request:new', request);
  }

  const plain = [];
  for (const room of rooms) {
    const { rowCount } = await query(
      `UPDATE rooms SET hk_status = CASE WHEN hk_status = 'cleaning' AND hk_assigned_to = $2 THEN 'cleaning' ELSE 'dirty' END,
         hk_assigned_to = $2, hk_decline_note = '', hk_note = CASE WHEN $3 = '' THEN hk_note ELSE $3 END, hk_updated_at = now()
       WHERE id = $1 AND hk_status <> 'inspect' AND ($4 OR hk_assigned_to IS NULL OR id = ANY($5))`,
      [room.id, staffId, note, by !== null, requestRooms],
    );
    if (!rowCount) continue;
    if (room.hk_assigned_to && room.hk_assigned_to !== staffId) before.add(room.hk_assigned_to);
    if (!requestRooms.includes(room.id)) plain.push(room.number);
    await broadcastRoom(hotelId, room.id);
  }
  if (plain.length) {
    await record({ hotelId, staffId: by, area: 'housekeeping', action: `Rooms given to ${person.name}${by ? '' : ' by the app'}`, detail: `${roomsText(plain)}${note && `, note: ${note}`}` });
    alertHk(hotelId, { staffIds: [staffId] }, plain.length === 1 ? `Clean room ${plain[0]}` : `${plain.length} rooms for you`, note || roomsText(plain));
  }
  const numbers = [...new Set([...given.map((q) => q.room_number), ...plain])];
  if (before.size && numbers.length) alertHk(hotelId, { staffIds: [...before] }, `${roomsText(numbers)}: no longer yours`, 'The job was given to somebody else');
  return { person: { id: person.id, name: person.name }, requests: given.length, rooms: plain.length, numbers };
}

/** Takes jobs away from somebody who cannot do them. Manual: the manager is rung. Auto: the others are. */
async function handBack(hotelId, staffId, { requestIds, roomIds, note }) {
  const { manual } = await housekeepingSetup(hotelId);
  const { rows: requests } = await query(
    `UPDATE requests SET assigned_to = NULL, status = 'open', accepted_at = NULL, assign_note = '', decline_note = $4,
       declined_by = array_append(declined_by, $3::int), step_at = now(), hk_late_at = NULL,
       updated_at = CASE WHEN status = 'in_progress' THEN now() ELSE updated_at END
     WHERE hotel_id = $1 AND id = ANY($2) AND assigned_to = $3 AND status IN ('open', 'in_progress') RETURNING id, type, stay_id`,
    [hotelId, requestIds, staffId, note],
  );
  const { rows: rooms } = await query(
    `UPDATE rooms SET hk_assigned_to = NULL, hk_status = 'dirty', hk_decline_note = $4, hk_declined_by = array_append(hk_declined_by, $3::int), hk_updated_at = now()
      WHERE hotel_id = $1 AND id = ANY($2) AND hk_assigned_to = $3 AND hk_status IN ('dirty', 'cleaning') RETURNING id, number, floor, hk_declined_by`,
    [hotelId, roomIds, staffId, note],
  );
  const ringing = new Set();
  for (const { id } of requests) {
    const request = await getRequest(hotelId, id);
    if (request.type === 'housekeeping') ringing.add(request.room_id);
    await record({ hotelId, stayId: request.stay_id, staffId, action: 'Handed the job back', detail: [REQUEST_LABELS[request.type], note].join(', ') });
    emitOps(hotelId, 'housekeeping', 'request:updated', request);
    await ringRequest(hotelId, request);
  }
  const waiting = [];
  for (const room of rooms) {
    await broadcastRoom(hotelId, room.id);
    if (ringing.has(room.id)) continue; // the guest's request already rang somebody
    await record({ hotelId, staffId, area: 'housekeeping', action: 'Handed the room back', detail: `Room ${room.number}, ${note}` });
    const next = manual ? null : await pickHousekeeper(hotelId, room.floor ?? '', { exclude: room.hk_declined_by });
    if (next) await assignJobs(hotelId, { staffId: next, roomIds: [room.id] });
    else waiting.push(room.number);
  }
  if (waiting.length) alertHk(hotelId, { managers: true }, `${roomsText(waiting)} ${waiting.length === 1 ? 'needs' : 'need'} a housekeeper`, note);
  return requests.length + rooms.length;
}

/** "Can't do it", with the reason. */
export async function declineJob(user, { requestId = null, roomId = null, reason }) {
  const { rows: [job] } = requestId
    ? await query("SELECT q.type, s.room_id FROM requests q JOIN stays s ON s.id = q.stay_id WHERE q.id = $1 AND q.hotel_id = $2 AND q.assigned_to = $3 AND q.status IN ('open', 'in_progress')", [requestId, user.hotelId, user.id])
    : await query("SELECT 'housekeeping' AS type, id AS room_id FROM rooms WHERE id = $1 AND hotel_id = $2 AND hk_assigned_to = $3 AND hk_status IN ('dirty', 'cleaning')", [roomId, user.hotelId, user.id]);
  if (!job) throw new HttpError(409, 'This job is not yours any more');
  const cleaning = job.type === 'housekeeping';
  const { rows: same } = cleaning ? await query(
    `SELECT q.id FROM requests q JOIN stays s ON s.id = q.stay_id
      WHERE q.hotel_id = $1 AND s.room_id = $2 AND s.active AND q.type = 'housekeeping' AND q.assigned_to = $3 AND q.status IN ('open', 'in_progress')`,
    [user.hotelId, job.room_id, user.id],
  ) : { rows: [] };
  await handBack(user.hotelId, user.id, {
    requestIds: [...new Set([...(requestId ? [requestId] : []), ...same.map((q) => q.id)])],
    roomIds: cleaning ? [job.room_id] : [], note: `${firstName(user.name)} can't do it: ${reason}`,
  });
}

/** Off duty: what they have not started goes back. gone = the account was switched off, so everything does. */
export async function releaseJobsOf(hotelId, staffId, name, { gone = false } = {}) {
  const { rows: requests } = await query(
    "SELECT id FROM requests WHERE hotel_id = $1 AND assigned_to = $2 AND department = 'housekeeping' AND status = ANY($3)",
    [hotelId, staffId, gone ? ['open', 'in_progress'] : ['open']],
  );
  // reassignRoomsOf moves the rooms of somebody who left.
  const { rows: rooms } = gone ? { rows: [] } : await query("SELECT id FROM rooms WHERE hotel_id = $1 AND hk_assigned_to = $2 AND hk_status = 'dirty'", [hotelId, staffId]);
  if (!requests.length && !rooms.length) return 0;
  return handBack(hotelId, staffId, {
    requestIds: requests.map((q) => q.id), roomIds: rooms.map((r) => r.id), note: `${firstName(name)} ${gone ? 'left the team' : 'went off duty'}`,
  });
}

/**
 * On duty, on a break (housekeepers only) or off duty. Off duty, the phone stays silent; housekeepers
 * also get no jobs. alone = nobody else of that department is on duty now.
 */
export async function changeDuty(by, staffId, duty) {
  const { hotelId } = by;
  const { rows: [person] } = await query(
    `UPDATE staff n SET duty = $3 FROM staff o WHERE o.id = n.id AND n.id = $1 AND n.hotel_id = $2 AND n.active AND ($3 <> 'break' OR n.role = 'housekeeping')
     RETURNING n.name, n.role, o.duty AS was`, [staffId, hotelId, duty],
  );
  if (!person) throw notFound('Staff member not found');
  const housekeeper = person.role === 'housekeeping';
  const desk = !departmentOf(person);
  const { rows: [others] } = await query(
    `SELECT count(*)::int AS n FROM staff WHERE hotel_id = $1 AND id <> $2 AND active AND duty = 'on' AND role = ANY($3)`,
    [hotelId, staffId, desk ? ['admin', 'reception'] : [person.role]],
  );
  const alone = duty !== 'on' && others.n === 0;
  if (person.was !== duty) {
    await record({
      hotelId, staffId: by.id, area: housekeeper ? 'housekeeping' : 'team',
      action: { on: 'On duty', break: 'On a break', off: 'Off duty' }[duty], detail: person.name,
    });
    emitTo(hotelId, { desk: true, managers: housekeeper, staffIds: [staffId] }, 'hk:changed', { staffId, duty });
    if (housekeeper && duty === 'off') await releaseJobsOf(hotelId, staffId, person.name);
    // Orders and repairs would ring nobody: the front desk should know.
    if (alone && ['kitchen', 'maintenance'].includes(person.role)) {
      emitTo(hotelId, { desk: true }, 'hk:alert', { title: `Nobody in ${DEPARTMENT_LABELS[person.role]} is on duty`, body: `${person.name} went off duty. Please watch the new ${person.role === 'kitchen' ? 'orders' : 'repairs'}.` });
    }
  }
  return { duty, alone };
}

/** After a switch between auto and manual, the jobs nobody has yet follow the new way. */
export async function handOverWaiting(hotelId) {
  const { manual } = await housekeepingSetup(hotelId);
  const { rows: requests } = await query(
    `UPDATE requests q SET step_at = now(), hk_late_at = NULL FROM stays s
      WHERE s.id = q.stay_id AND s.active AND q.hotel_id = $1 AND q.department = 'housekeeping' AND q.status = 'open' AND q.assigned_to IS NULL RETURNING q.id`,
    [hotelId],
  );
  const { rows: rooms } = await query( // a room with an open guest request goes with that request
    `SELECT r.id, r.floor FROM rooms r WHERE r.hotel_id = $1 AND r.hk_status = 'dirty' AND r.hk_assigned_to IS NULL
        AND NOT EXISTS (SELECT 1 FROM requests q JOIN stays s ON s.id = q.stay_id WHERE s.room_id = r.id AND s.active AND q.type = 'housekeeping' AND q.status = 'open')`,
    [hotelId],
  );
  emitTo(hotelId, { desk: true, dept: 'housekeeping' }, 'hk:changed', { manual });
  if (manual) {
    const n = requests.length + rooms.length;
    if (n) alertHk(hotelId, { managers: true }, 'Manual is on', `${n} ${n === 1 ? 'job is' : 'jobs are'} waiting for you`);
    return;
  }
  for (const { id } of requests) await ringRequest(hotelId, await getRequest(hotelId, id));
  const plan = new Map();
  const people = await listHousekeepers(hotelId);
  const load = new Map(people.filter((p) => p.can_take).map((p) => [p.id, p.jobs]));
  for (const room of rooms) { // spread them: floor first, then the fewest jobs
    const [best] = people.filter((p) => load.has(p.id))
      .sort((a, b) => onFloor(b, room) - onFloor(a, room) || load.get(a.id) - load.get(b.id));
    if (!best) break;
    load.set(best.id, load.get(best.id) + 1);
    plan.set(best.id, [...(plan.get(best.id) ?? []), room.id]);
  }
  for (const [staffId, roomIds] of plan) await assignJobs(hotelId, { staffId, roomIds });
}
const onFloor = (person, room) => Number(Boolean(room.floor) && person.floors.split(',').map((f) => f.trim()).includes(room.floor));

/**
 * Runs with the late-work job (jobs/escalation.js).
 * 1. Manual, nobody chosen for 3 minutes: the best housekeeper on duty gets the job and the manager is told.
 * 2. Given to somebody who has not accepted for 3 minutes: the manager gets a red alert, that person is rung again.
 * After the hotel's own limit the front desk and admin are alerted as well (jobs/escalation.js).
 */
export async function watchHousekeeping() {
  const late = `make_interval(mins => ${STEP_MINUTES})`;
  const { rows: waiting } = await query(
    `SELECT q.id, q.hotel_id, q.type, q.declined_by, q.hk_late_at, r.number, r.floor FROM requests q JOIN stays s ON s.id = q.stay_id JOIN rooms r ON r.id = s.room_id JOIN hotels h ON h.id = q.hotel_id
      WHERE q.department = 'housekeeping' AND q.status = 'open' AND q.assigned_to IS NULL AND s.active AND ${HOTEL_ACTIVE} AND ${MANUAL}
        AND q.step_at <= now() - ${late} ORDER BY q.id`,
  );
  for (const q of waiting) {
    const staffId = await pickHousekeeper(q.hotel_id, q.floor ?? '', { exclude: q.declined_by });
    if (staffId) {
      const { requests, person } = await assignJobs(q.hotel_id, { staffId, requestIds: [q.id] });
      if (requests) alertHk(q.hotel_id, { managers: true }, `Room ${q.number} given to ${person.name}`, `Nobody was chosen for ${STEP_MINUTES} minutes, so the app did it`);
    } else {
      const { rowCount } = await query('UPDATE requests SET hk_late_at = now() WHERE id = $1 AND hk_late_at IS NULL AND assigned_to IS NULL', [q.id]);
      if (rowCount) emitTo(q.hotel_id, { managers: true }, 'request:escalated', { ...(await getRequest(q.hotel_id, q.id)), alert_level: 1, why: 'No housekeeper is on duty for it' });
    }
  }

  const { rows: rooms } = await query(
    `SELECT r.id, r.hotel_id, r.number, r.floor, r.hk_declined_by FROM rooms r JOIN hotels h ON h.id = r.hotel_id
      WHERE r.hk_status = 'dirty' AND r.hk_priority AND NOT r.dnd AND r.hk_assigned_to IS NULL AND ${HOTEL_ACTIVE} AND ${MANUAL}
        AND r.hk_updated_at <= now() - ${late}`,
  );
  for (const r of rooms) {
    const staffId = await pickHousekeeper(r.hotel_id, r.floor ?? '', { exclude: r.hk_declined_by });
    if (!staffId) continue;
    const { person, rooms: n } = await assignJobs(r.hotel_id, { staffId, roomIds: [r.id] });
    if (n) alertHk(r.hotel_id, { managers: true }, `Room ${r.number} given to ${person.name}`, `Nobody was chosen for ${STEP_MINUTES} minutes, so the app did it`);
  }

  const { rows: ignored } = await query(
    `UPDATE requests q SET hk_late_at = now() FROM stays s, hotels h
      WHERE s.id = q.stay_id AND h.id = q.hotel_id AND s.active AND ${HOTEL_ACTIVE} AND q.department = 'housekeeping' AND q.status = 'open'
        AND q.assigned_to IS NOT NULL AND q.hk_late_at IS NULL AND q.step_at <= now() - ${late} RETURNING q.id, q.hotel_id, q.assigned_to`,
  );
  for (const q of ignored) {
    const request = await getRequest(q.hotel_id, q.id);
    emitTo(q.hotel_id, { managers: true, staffIds: [q.assigned_to] }, 'request:escalated', { ...request, alert_level: 1, why: `${request.assigned_name} has not accepted it` });
  }
  return waiting.length + rooms.length + ignored.length;
}

/** Jobs done and average time per housekeeper, for one day in the hotel's own time zone (default: today). */
export async function dailyReport(hotelId, day = null) {
  const { rows } = await query(
    `WITH d AS (SELECT h.id, COALESCE($2::date, (now() AT TIME ZONE h.timezone)::date) AS day, h.timezone AS tz FROM hotels h WHERE h.id = $1),
     jobs AS (
       SELECT c.staff_id, 'room' AS kind, extract(epoch FROM c.finished_at - c.started_at) / 60 AS minutes
         FROM hk_cleanings c, d WHERE c.hotel_id = d.id AND c.finished_at >= (d.day::timestamp AT TIME ZONE d.tz) AND c.finished_at < ((d.day + 1)::timestamp AT TIME ZONE d.tz)
       UNION ALL
       SELECT q.assigned_to, 'request', extract(epoch FROM q.updated_at - q.accepted_at) / 60
         FROM requests q, d WHERE q.hotel_id = d.id AND q.department = 'housekeeping' AND q.type <> 'housekeeping' AND q.status = 'done'
          AND q.updated_at >= (d.day::timestamp AT TIME ZONE d.tz) AND q.updated_at < ((d.day + 1)::timestamp AT TIME ZONE d.tz))
     SELECT st.id, st.name, to_char((SELECT day FROM d), 'YYYY-MM-DD') AS day,
            count(j.*) FILTER (WHERE j.kind = 'room')::int AS rooms, count(j.*) FILTER (WHERE j.kind = 'request')::int AS requests,
            round(avg(j.minutes) FILTER (WHERE j.kind = 'room'))::int AS room_minutes, round(avg(j.minutes) FILTER (WHERE j.kind = 'request'))::int AS request_minutes
       FROM staff st LEFT JOIN jobs j ON j.staff_id = st.id
      WHERE st.hotel_id = $1 AND st.role = 'housekeeping' GROUP BY st.id HAVING st.active OR count(j.*) > 0
      ORDER BY count(j.*) DESC, st.name`,
    [hotelId, day],
  );
  return rows;
}
