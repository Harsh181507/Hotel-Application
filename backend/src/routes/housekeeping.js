// Housekeeping board: /api/staff/housekeeping/...
// Front desk and housekeeping manager see and manage every room; housekeepers update the rooms they clean.
import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { HK_ASSIGNERS } from '../lib/departments.js';
import { assignJobs, dailyReport, declineJob, handOverWaiting, releaseJobsOf } from '../lib/assign.js';
import { housekeepingSetup, listHousekeepers } from '../lib/duty.js';
import { emitTo } from '../lib/realtime.js';
import { requireRoles, requireStaff, userLimiter } from '../middleware/auth.js';
import { HttpError, notFound } from '../lib/errors.js';
import { recordWork } from '../lib/history.js';
import {
  broadcastRoom, completeRoomCleaning, getHkRoom, listHkRooms, markDailyCleaning, markRoomDirty, sendRoomBack, startCleaning,
} from '../lib/housekeeping.js';

const router = Router();
router.use(requireStaff, userLimiter, requireRoles(...HK_ASSIGNERS, 'housekeeping'));
const assigner = requireRoles(...HK_ASSIGNERS); // front desk and housekeeping manager
const id = z.coerce.number().int().positive();
export const declineReason = z.object({ reason: z.string().trim().min(1, 'choose a reason').max(200) });

async function roomOr404(req) {
  const room = await getHkRoom(req.user.hotelId, id.parse(req.params.id));
  if (!room) throw notFound('Room not found');
  return room;
}

// GET /api/staff/housekeeping/rooms
router.get('/rooms', async (req, res) => {
  res.json(await listHkRooms(req.user.hotelId));
});

// GET /api/staff/housekeeping/staff?floor=1&not=5,6  -> housekeepers with their jobs, best choice first
router.get('/staff', assigner, async (req, res) => {
  const q = z.object({ floor: z.string().max(10).default(''), not: z.string().regex(/^[\d,]*$/).max(200).default('') }).parse(req.query);
  res.json(await listHousekeepers(req.user.hotelId, { floor: q.floor, exclude: q.not.split(',').filter(Boolean).map(Number) }));
});

// GET /api/staff/housekeeping/setup  -> Auto or Manual, and (for a housekeeper) whether they are on duty
router.get('/setup', async (req, res) => {
  const { mode, manual, hasManager } = await housekeepingSetup(req.user.hotelId);
  const { rows: [me] } = await query('SELECT duty FROM staff WHERE id = $1', [req.user.id]);
  res.json({ mode, manual, hasManager, duty: me.duty });
});

// PUT /api/staff/housekeeping/mode  { mode: auto | manual }
router.put('/mode', assigner, async (req, res) => {
  const { mode } = z.object({ mode: z.enum(['auto', 'manual']) }).parse(req.body);
  const before = await housekeepingSetup(req.user.hotelId);
  if (mode === 'manual' && !before.hasManager) throw new HttpError(409, 'Add a housekeeping manager in Team first');
  if (mode !== before.mode) {
    await query('UPDATE hotels SET hk_mode = $2 WHERE id = $1', [req.user.hotelId, mode]);
    await recordWork(req, 'housekeeping', `Switched to ${mode === 'manual' ? 'Manual' : 'Auto'}`);
    await handOverWaiting(req.user.hotelId);
  }
  res.json(await housekeepingSetup(req.user.hotelId));
});

// PUT /api/staff/housekeeping/duty  { duty: on | break | off, staffId? }   (housekeepers: only their own)
router.put('/duty', async (req, res) => {
  const b = z.object({ duty: z.enum(['on', 'break', 'off']), staffId: id.optional() }).parse(req.body);
  const { hotelId } = req.user;
  const staffId = b.staffId ?? req.user.id;
  if (staffId !== req.user.id && !HK_ASSIGNERS.includes(req.user.role)) throw new HttpError(403, 'Your role cannot do this');
  const { rows: [person] } = await query(
    `UPDATE staff n SET duty = $3 FROM staff o WHERE o.id = n.id AND n.id = $1 AND n.hotel_id = $2 AND n.role = 'housekeeping' AND n.active
     RETURNING n.name, n.duty, o.duty AS was`, [staffId, hotelId, b.duty],
  );
  if (!person) throw notFound('Housekeeper not found');
  if (person.was !== b.duty) {
    await recordWork(req, 'housekeeping', { on: 'On duty', break: 'On a break', off: 'Off duty' }[b.duty], person.name);
    emitTo(hotelId, { desk: true, managers: true, staffIds: [staffId] }, 'hk:changed', { staffId, duty: b.duty });
    if (b.duty === 'off') await releaseJobsOf(hotelId, staffId, person.name);
  }
  res.json({ duty: person.duty });
});

// POST /api/staff/housekeeping/assign  { staffId, requestIds?, roomIds?, note? }  -> one person gets these jobs
router.post('/assign', assigner, async (req, res) => {
  const b = z.object({
    staffId: id, requestIds: z.array(id).max(100).default([]), roomIds: z.array(id).max(300).default([]), note: z.string().trim().max(200).default(''),
  }).parse(req.body);
  res.json(await assignJobs(req.user.hotelId, { by: req.user.id, ...b }));
});

// POST /api/staff/housekeeping/rooms/:id/decline  { reason }  -> "Can't do it"
router.post('/rooms/:id/decline', requireRoles('housekeeping'), async (req, res) => {
  await declineJob(req.user, { roomId: id.parse(req.params.id), reason: declineReason.parse(req.body).reason });
  res.json({ ok: true });
});

// GET /api/staff/housekeeping/report?day=2026-10-14  -> jobs done and average minutes per housekeeper
router.get('/report', assigner, async (req, res) => {
  const { day } = z.object({ day: z.iso.date().optional() }).parse(req.query);
  res.json(await dailyReport(req.user.hotelId, day ?? null));
});

// POST /api/staff/housekeeping/rooms/:id/status  { status: dirty | cleaning | clean | ready }
//   clean = "I finished cleaning" (goes to inspection if the hotel requires it)
//   ready = inspected / approved (front desk, manager); dirty on a room that waits for the check = sent back, with a note
router.post('/rooms/:id/status', async (req, res) => {
  const { status, note } = z.object({ status: z.enum(['dirty', 'cleaning', 'clean', 'ready']), note: z.string().trim().max(200).default('') }).parse(req.body);
  const room = await roomOr404(req);
  const { hotelId } = req.user;
  const checker = HK_ASSIGNERS.includes(req.user.role);
  if (!checker) {
    if (status === 'ready') throw new HttpError(403, 'Somebody else checks the room');
    if (room.hk_assigned_to !== req.user.id && (await housekeepingSetup(hotelId)).manual) {
      throw new HttpError(409, room.hk_assigned_to ? `${room.hk_assigned_name} has this room` : 'The housekeeping manager gives out the rooms');
    }
  }
  let updated;
  const sentBack = status === 'dirty' && room.hk_status === 'inspect' && checker;
  if (sentBack) updated = await sendRoomBack(hotelId, room.id, note);
  else if (status === 'dirty') updated = await markRoomDirty(hotelId, room.id);
  else if (status === 'cleaning') updated = await startCleaning(hotelId, room.id, req.user.role === 'housekeeping' ? req.user.id : null);
  else if (status === 'clean') updated = await completeRoomCleaning(hotelId, room.id, { staffId: req.user.id });
  else updated = await completeRoomCleaning(hotelId, room.id, { inspected: true, staffId: req.user.id });
  await recordWork(req, 'housekeeping', sentBack ? 'Sent back after the check' : { dirty: 'Needs cleaning', cleaning: 'Cleaning started', clean: 'Cleaning finished', ready: 'Ready for guests' }[status], `Room ${room.number}${note && `, ${note}`}`);
  res.json(updated);
});

// PATCH /api/staff/housekeeping/rooms/:id  { assignedTo?, priority?, note? }   (front desk, manager)
router.patch('/rooms/:id', assigner, async (req, res) => {
  const b = z.object({
    assignedTo: z.number().int().positive().nullable().optional(),
    priority: z.boolean().optional(),
    note: z.string().trim().max(200).optional(),
  }).parse(req.body);
  const room = await roomOr404(req);
  if (b.assignedTo && b.assignedTo !== room.hk_assigned_to) {
    // A clean room only gets its next housekeeper; a dirty one is a job and rings them.
    if (['dirty', 'cleaning'].includes(room.hk_status)) await assignJobs(req.user.hotelId, { by: req.user.id, staffId: b.assignedTo, roomIds: [room.id] });
    else if (!(await listHousekeepers(req.user.hotelId)).some((h) => h.id === b.assignedTo)) throw notFound('Housekeeper not found');
  }
  await query(
    `UPDATE rooms SET
       hk_assigned_to = CASE WHEN $3 THEN $4::int ELSE hk_assigned_to END,
       hk_priority = COALESCE($5, hk_priority),
       hk_note = COALESCE($6, hk_note),
       hk_updated_at = now()
     WHERE id = $1 AND hotel_id = $2`,
    [room.id, req.user.hotelId, b.assignedTo !== undefined, b.assignedTo ?? null, b.priority ?? null, b.note ?? null],
  );
  const updated = await broadcastRoom(req.user.hotelId, room.id);
  const changes = [
    b.assignedTo !== undefined && (updated.hk_assigned_name ? `given to ${updated.hk_assigned_name}` : 'given to nobody'),
    b.priority !== undefined && (b.priority ? 'clean first' : 'normal priority'),
    b.note !== undefined && (b.note ? `note: ${b.note}` : 'note removed'),
  ].filter(Boolean);
  if (changes.length) await recordWork(req, 'housekeeping', 'Cleaning plan changed', `Room ${room.number}, ${changes.join(', ')}`);
  res.json(updated);
});

// POST /api/staff/housekeeping/daily  -> occupied rooms need their daily cleaning
router.post('/daily', assigner, async (req, res) => {
  const marked = await markDailyCleaning(req.user.hotelId);
  await recordWork(req, 'housekeeping', 'Daily cleaning started', `${marked} rooms`);
  res.json({ marked });
});

export default router;
