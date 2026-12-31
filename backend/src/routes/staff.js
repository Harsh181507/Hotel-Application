// Everything staff can do. All routes need a staff token, and every query is
// limited to the staff member's own hotel (req.user.hotelId).
// Front-desk roles (admin, reception) can use everything here; department
// roles (housekeeping, kitchen, maintenance) only their own tasks.
import { Router } from 'express';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { config } from '../config.js';
import { query, transaction } from '../db/pool.js';
import { requireAdmin, requireRoles, requireStaff, userLimiter } from '../middleware/auth.js';
import { HttpError, notFound } from '../lib/errors.js';
import { newAccessCode, newRoomToken } from '../lib/codes.js';
import { broadcastMessage, listConversations, listMessages, markRead, saveMessage } from '../lib/chat.js';
import { emitToStaff, endGuestSessions, endStaffSessions } from '../lib/realtime.js';
import { ALL_ROLES, departmentOf, DEPARTMENTS, HK_ASSIGNERS } from '../lib/departments.js';
import { getRequest, listRequests, setRequestStatus } from '../lib/requests.js';
import { listLate } from '../lib/late.js';
import { changeDuty, declineJob, handOverWaiting, releaseJobsOf } from '../lib/assign.js';
import { hkSetupFor, housekeepingSetup } from '../lib/duty.js';
import { pendingPayments } from '../lib/billing.js';
import { declineReason } from './housekeeping.js';
import { invalidateFaqCache } from '../lib/autopilot.js';
import { subscriptionOf } from '../lib/subscription.js';
import { listOrders, stayBill } from '../lib/orders.js';
import { completeRoomCleaning, floorOf, listHkRooms, markRoomDirty, reassignRoomsOf } from '../lib/housekeeping.js';
import { record, recordWork } from '../lib/history.js';
import { createFeedbackForm } from './feedback.js';

const router = Router();
router.use(requireStaff, userLimiter);
const desk = requireRoles('admin', 'reception');

const id = z.coerce.number().int().positive();
const guestLogin = z.string().trim().regex(/^[A-Za-z0-9-]{3,32}$/, 'use 3-32 letters, digits or dashes');
const guestName = z.string().trim().min(1).max(100);
// Optional. Kept for Signmozo's backup in Google Sheets (see jobs/retention.js).
const guestPhone = z.string().trim().max(20).regex(/^$|^\+?[0-9][0-9 -]{5,18}[0-9]$/, 'enter a phone number like +91 98765 43210');
// Staff log in with an email OR a simple username (many housekeepers have no email).
const loginId = z.string().trim().toLowerCase().regex(/^[a-z0-9._@+-]{3,100}$/, 'use 3-100 letters, digits, dots or @');
const floorsList = z.string().trim().max(100).regex(/^[0-9A-Za-z,\s]*$/, 'floors like "1,2"').default('');
const pageSchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Records something about one guest's stay.
const recordStay = (req, stayId, action, detail = '') => record({ hotelId: req.user.hotelId, stayId, staffId: req.user.id, action, detail });

const roomLink = (qrToken) => `${config.guestAppUrl}/guest/?room=${qrToken}`;

// Loads a stay that belongs to this staff member's hotel, or 404s.
async function getStay(req, { activeOnly = true } = {}) {
  const { rows: [stay] } = await query(
    `SELECT s.*, r.number AS room_number FROM stays s JOIN rooms r ON r.id = s.room_id
      WHERE s.id = $1 AND s.hotel_id = $2 ${activeOnly ? 'AND s.active' : ''}`,
    [id.parse(req.params.id), req.user.hotelId],
  );
  if (!stay) throw notFound('Guest stay not found');
  return stay;
}

const publicStay = (s) => ({
  id: s.id, roomId: s.room_id, roomNumber: s.room_number, guestName: s.guest_name,
  guestPhone: s.guest_phone ?? '', guestLogin: s.guest_login, active: s.active, checkedInAt: s.checked_in_at, checkedOutAt: s.checked_out_at,
});

// ---------- Me ----------

router.get('/me', async (req, res) => {
  const { rows: [me] } = await query('SELECT duty FROM staff WHERE id = $1', [req.user.id]);
  res.json({ id: req.user.id, name: req.user.name, role: req.user.role, duty: me.duty });
});

// PUT /api/staff/me/duty  { duty: on | off }   (housekeepers also: break)
router.put('/me/duty', async (req, res) => {
  const { duty } = z.object({ duty: z.enum(['on', 'break', 'off']) }).parse(req.body);
  if (duty === 'break' && req.user.role !== 'housekeeping') throw new HttpError(400, 'Choose on duty or off duty');
  res.json(await changeDuty(req.user, req.user.id, duty));
});

// POST /api/staff/me/password  { currentPassword, newPassword }
router.post('/me/password', async (req, res) => {
  const { currentPassword, newPassword } = z.object({
    currentPassword: z.string(),
    newPassword: z.string().min(8).max(200),
  }).parse(req.body);
  const { rows: [me] } = await query('SELECT password_hash FROM staff WHERE id = $1', [req.user.id]);
  if (!(await bcrypt.compare(currentPassword, me.password_hash))) throw new HttpError(400, 'Current password is wrong');
  await query('UPDATE staff SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(newPassword, 10), req.user.id]);
  res.json({ ok: true });
});

// ---------- Rooms & check-in (front desk) ----------

// GET /api/staff/rooms  -> every room, its QR link, cleaning status and current guest
router.get('/rooms', desk, async (req, res) => {
  const { rows } = await query(
    `SELECT r.id, r.number, r.qr_token, r.hk_status, r.dnd, s.id AS stay_id, s.guest_name, s.guest_phone, s.guest_login, s.checked_in_at
       FROM rooms r LEFT JOIN stays s ON s.room_id = r.id AND s.active
      WHERE r.hotel_id = $1
      ORDER BY length(r.number), r.number`,
    [req.user.hotelId],
  );
  res.json(rows.map((r) => ({
    id: r.id,
    number: r.number,
    link: roomLink(r.qr_token),
    hkStatus: r.hk_status,
    dnd: r.dnd,
    stay: r.stay_id ? { id: r.stay_id, guestName: r.guest_name, guestPhone: r.guest_phone, guestLogin: r.guest_login, checkedInAt: r.checked_in_at } : null,
  })));
});

// POST /api/staff/rooms  { number: "111" }   (admin)
router.post('/rooms', requireAdmin, async (req, res) => {
  const { number } = z.object({ number: z.string().trim().min(1).max(20) }).parse(req.body);
  // The plan's room limit (set by Signmozo on the owner page). Locking the
  // hotel row makes two rooms added at the same moment wait for each other.
  const room = await transaction(async (db) => {
    const { rows: [plan] } = await db.query('SELECT max_rooms FROM hotels WHERE id = $1 FOR UPDATE', [req.user.hotelId]);
    if (plan?.max_rooms != null) {
      const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM rooms WHERE hotel_id = $1', [req.user.hotelId]);
      if (n >= plan.max_rooms) {
        throw new HttpError(403, `Your plan allows ${plan.max_rooms} rooms and all are set up. Contact Signmozo to add more rooms.`);
      }
    }
    const { rows: [r] } = await db.query(
      'INSERT INTO rooms (hotel_id, number, qr_token, floor) VALUES ($1, $2, $3, $4) RETURNING id, number, qr_token, hk_status, dnd',
      [req.user.hotelId, number, newRoomToken(), floorOf(number)],
    );
    return r;
  });
  await recordWork(req, 'rooms', 'Room added', `Room ${room.number}`);
  res.status(201).json({ id: room.id, number: room.number, link: roomLink(room.qr_token), hkStatus: room.hk_status, dnd: room.dnd, stay: null });
});

// DELETE /api/staff/rooms/:id   (admin; only when no guest is checked in)
router.delete('/rooms/:id', requireAdmin, async (req, res) => {
  const roomId = id.parse(req.params.id);
  const { rows: [busy] } = await query('SELECT 1 FROM stays WHERE room_id = $1 AND active', [roomId]);
  if (busy) throw new HttpError(409, 'Check the guest out first');
  const { rows: [gone] } = await query('DELETE FROM rooms WHERE id = $1 AND hotel_id = $2 RETURNING number', [roomId, req.user.hotelId]);
  if (!gone) throw notFound('Room not found');
  await recordWork(req, 'rooms', 'Room deleted', `Room ${gone.number}, with its past guests`);
  res.status(204).end();
});

// POST /api/staff/rooms/:id/checkin  { guestName, guestLogin, guestPhone? }
// Returns the 6-digit code ONCE. Only its hash is stored.
router.post('/rooms/:id/checkin', desk, async (req, res) => {
  const body = z.object({ guestName, guestLogin, guestPhone: guestPhone.default('') }).parse(req.body);
  const roomId = id.parse(req.params.id);
  const { rows: [room] } = await query('SELECT id, number, qr_token FROM rooms WHERE id = $1 AND hotel_id = $2', [roomId, req.user.hotelId]);
  if (!room) throw notFound('Room not found');

  const code = newAccessCode();
  let stay;
  try {
    ({ rows: [stay] } = await query(
      `INSERT INTO stays (hotel_id, room_id, guest_name, guest_login, code_hash, guest_phone)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [req.user.hotelId, room.id, body.guestName, body.guestLogin, await bcrypt.hash(code, 10), body.guestPhone],
    ));
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, `Room ${room.number} already has a guest checked in`);
    throw err;
  }
  await recordStay(req, stay.id, 'Checked in', `Room ${room.number}`);
  // A new guest starts with Do-not-disturb off.
  await query('UPDATE rooms SET dnd = false WHERE id = $1', [room.id]);
  stay.room_number = room.number;
  emitToStaff(req.user.hotelId, 'stay:updated', publicStay(stay));
  res.status(201).json({ stay: publicStay(stay), guestId: stay.guest_login, code, link: roomLink(room.qr_token) });
});

// PATCH /api/staff/stays/:id  { guestName?, guestLogin?, guestPhone? }
router.patch('/stays/:id', desk, async (req, res) => {
  const body = z.object({ guestName: guestName.optional(), guestLogin: guestLogin.optional(), guestPhone: guestPhone.optional() }).parse(req.body);
  // Only the phone number can still be added after check-out (typed when the bill goes out on WhatsApp).
  const stay = await getStay(req, { activeOnly: body.guestName !== undefined || body.guestLogin !== undefined || body.guestPhone === undefined });
  const name = body.guestName ?? stay.guest_name;
  const phone = body.guestPhone ?? stay.guest_phone;
  // A changed name or phone is backed up again (a new row in the Google Sheet).
  const changed = name !== stay.guest_name || phone !== stay.guest_phone;
  const { rows: [updated] } = await query(
    `UPDATE stays SET guest_name = $2, guest_login = $3, guest_phone = $4,
            backed_up_at = CASE WHEN $5 THEN NULL ELSE backed_up_at END
      WHERE id = $1 RETURNING *`,
    [stay.id, name, body.guestLogin ?? stay.guest_login, phone, changed],
  );
  const changes = [
    name !== stay.guest_name && `name ${stay.guest_name} to ${name}`,
    phone !== stay.guest_phone && `phone ${stay.guest_phone || 'none'} to ${phone || 'none'}`,
    updated.guest_login !== stay.guest_login && `guest ID ${stay.guest_login} to ${updated.guest_login}`,
  ].filter(Boolean);
  if (changes.length) await recordStay(req, stay.id, 'Guest details changed', changes.join(', '));
  updated.room_number = stay.room_number;
  emitToStaff(req.user.hotelId, 'stay:updated', publicStay(updated));
  res.json(publicStay(updated));
});

// POST /api/staff/stays/:id/new-code  -> new 6-digit code; guest's devices are logged out
router.post('/stays/:id/new-code', desk, async (req, res) => {
  const stay = await getStay(req);
  const code = newAccessCode();
  await query(
    `UPDATE stays SET code_hash = $2, token_version = token_version + 1, failed_attempts = 0, locked_until = NULL
      WHERE id = $1`,
    [stay.id, await bcrypt.hash(code, 10)],
  );
  await recordStay(req, stay.id, 'New login code given');
  endGuestSessions(stay.id, 'code_changed');
  res.json({ guestId: stay.guest_login, code });
});

// GET /api/staff/stays/:id/bill  -> room-service orders + total (shown at check-out)
router.get('/stays/:id/bill', desk, async (req, res) => {
  const stay = await getStay(req, { activeOnly: false });
  res.json(await stayBill(req.user.hotelId, stay.id));
});

// POST /api/staff/stays/:id/checkout  -> the room goes to housekeeping for cleaning
router.post('/stays/:id/checkout', desk, async (req, res) => {
  const stay = await getStay(req);
  const { rows: [updated] } = await query(
    `UPDATE stays SET active = false, checked_out_at = now(), token_version = token_version + 1
      WHERE id = $1 RETURNING *`,
    [stay.id],
  );
  updated.room_number = stay.room_number;
  await recordStay(req, stay.id, 'Checked out');
  // The guest's open app switches to the thank-you page, which asks for a Google rating.
  const feedbackToken = await createFeedbackForm({ query }, req.user.hotelId, stay.id);
  endGuestSessions(stay.id, 'checked_out', { feedback: feedbackToken });
  await query('UPDATE rooms SET dnd = false WHERE id = $1', [stay.room_id]);
  await markRoomDirty(req.user.hotelId, stay.room_id, { priority: true, note: 'Check-out cleaning' });
  emitToStaff(req.user.hotelId, 'stay:updated', publicStay(updated));
  const { rows: [{ review_url: reviewUrl }] } = await query('SELECT review_url FROM hotels WHERE id = $1', [req.user.hotelId]);
  res.json({ ...publicStay(updated), feedbackPath: `/feedback/${feedbackToken}`, reviewUrl: reviewUrl || null });
});

// ---------- Chat (front desk) ----------

// GET /api/staff/conversations  -> active guests, newest activity first
router.get('/conversations', desk, async (req, res) => {
  res.json(await listConversations(req.user.hotelId));
});

// GET /api/staff/stays/:id/messages?before=<id>&limit=50  (works for past stays too)
router.get('/stays/:id/messages', desk, async (req, res) => {
  const stay = await getStay(req, { activeOnly: false });
  res.json(await listMessages(stay.id, pageSchema.parse(req.query)));
});

// POST /api/staff/stays/:id/messages  { body }
router.post('/stays/:id/messages', desk, async (req, res) => {
  const { body } = z.object({ body: z.string().trim().min(1).max(2000) }).parse(req.body);
  const stay = await getStay(req);
  const message = await saveMessage({ stayId: stay.id, sender: 'staff', staffId: req.user.id, body });
  broadcastMessage(req.user.hotelId, message);
  res.status(201).json(message);
});

// POST /api/staff/stays/:id/read  -> staff has seen the guest's messages
router.post('/stays/:id/read', desk, async (req, res) => {
  const stay = await getStay(req);
  const count = await markRead({ hotelId: req.user.hotelId, stayId: stay.id, readerType: 'staff' });
  res.json({ marked: count });
});

// ---------- Service requests / department tasks ----------

const statusEnum = z.enum(['open', 'in_progress', 'done', 'cancelled']);

// GET /api/staff/requests?status=open&department=kitchen
// Department staff always get their own department's requests only.
router.get('/requests', async (req, res) => {
  const q = z.object({ status: z.enum(['open', 'in_progress', 'done', 'cancelled', 'late']).optional(), department: z.enum(DEPARTMENTS).optional() }).parse(req.query);
  const department = departmentOf(req.user) ?? q.department ?? null;
  res.json(await listRequests(req.user.hotelId, { status: q.status ?? null, department, user: req.user }));
});

// GET /api/staff/late  -> everything that is late right now, for the red bar on the staff screens.
router.get('/late', async (req, res) => res.json(await listLate(req.user)));

// PATCH /api/staff/requests/:id  { status }  ("in_progress" = accept: it becomes yours)
// The guest gets an automatic chat message about every change.
router.patch('/requests/:id', async (req, res) => {
  const { status } = z.object({ status: statusEnum }).parse(req.body);
  const requestId = id.parse(req.params.id);
  const existing = await getRequest(req.user.hotelId, requestId);
  const myDept = departmentOf(req.user);
  if (!existing || (myDept && existing.department !== myDept)) throw notFound('Request not found');

  // A housekeeper only works on their own jobs, or in auto on one that is still free.
  const housekeeper = req.user.role === 'housekeeping';
  if (housekeeper && existing.assigned_to !== req.user.id && !['done', 'cancelled'].includes(existing.status)) {
    const { manual } = await housekeepingSetup(req.user.hotelId);
    if (manual && !existing.assigned_to) throw new HttpError(409, 'The housekeeping manager gives out this job');
    if (existing.assigned_to && (manual || existing.status === 'open')) throw new HttpError(409, `${existing.assigned_name} already has this job`);
  }
  const request = await setRequestStatus(req.user.hotelId, requestId, status, { staffId: req.user.id, unlessTaken: housekeeper && status === 'in_progress' });
  // Finishing a cleaning request also marks the room clean on the board.
  if (request.type === 'housekeeping' && status === 'done') {
    const { rows: [stay] } = await query('SELECT room_id FROM stays WHERE id = $1', [request.stay_id]);
    if (stay) await completeRoomCleaning(req.user.hotelId, stay.room_id, { staffId: req.user.id });
  }
  res.json(request);
});

// POST /api/staff/requests/:id/decline  { reason }  -> "Can't do it": back to the manager, or to the others
router.post('/requests/:id/decline', requireRoles('housekeeping'), async (req, res) => {
  await declineJob(req.user, { requestId: id.parse(req.params.id), reason: declineReason.parse(req.body).reason });
  res.json({ ok: true });
});

// ---------- Local answers (FAQs) ----------

const faqSchema = z.object({
  category: z.string().trim().min(1).max(50).default('General'),
  question: z.string().trim().min(1).max(300),
  answer: z.string().trim().min(1).max(5000),
  keywords: z.string().trim().max(500).default(''),
  sortOrder: z.number().int().default(0),
});
const FAQ_COLUMNS = 'id, category, question, answer, keywords, sort_order';

router.get('/faqs', desk, async (req, res) => {
  const { rows } = await query(
    `SELECT ${FAQ_COLUMNS} FROM faqs WHERE hotel_id = $1 ORDER BY sort_order, id`,
    [req.user.hotelId],
  );
  res.json(rows);
});

router.post('/faqs', desk, async (req, res) => {
  const f = faqSchema.parse(req.body);
  const { rows: [faq] } = await query(
    `INSERT INTO faqs (hotel_id, category, question, answer, keywords, sort_order) VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING ${FAQ_COLUMNS}`,
    [req.user.hotelId, f.category, f.question, f.answer, f.keywords, f.sortOrder],
  );
  invalidateFaqCache(req.user.hotelId);
  await recordWork(req, 'answers', 'Answer added', faq.question);
  res.status(201).json(faq);
});

router.put('/faqs/:id', desk, async (req, res) => {
  const f = faqSchema.parse(req.body);
  const { rows: [faq] } = await query(
    `UPDATE faqs SET category = $3, question = $4, answer = $5, keywords = $6, sort_order = $7, updated_at = now()
      WHERE id = $1 AND hotel_id = $2 RETURNING ${FAQ_COLUMNS}`,
    [id.parse(req.params.id), req.user.hotelId, f.category, f.question, f.answer, f.keywords, f.sortOrder],
  );
  if (!faq) throw notFound('FAQ not found');
  invalidateFaqCache(req.user.hotelId);
  await recordWork(req, 'answers', 'Answer changed', faq.question);
  res.json(faq);
});

router.delete('/faqs/:id', desk, async (req, res) => {
  const { rows: [gone] } = await query('DELETE FROM faqs WHERE id = $1 AND hotel_id = $2 RETURNING question', [id.parse(req.params.id), req.user.hotelId]);
  if (!gone) throw notFound('FAQ not found');
  await recordWork(req, 'answers', 'Answer deleted', gone.question);
  invalidateFaqCache(req.user.hotelId);
  res.status(204).end();
});

// ---------- Hotel settings (admin) ----------

const SETTINGS_COLUMNS = `name, address, phone, autopilot_mode, night_start, night_end, timezone, escalate_after_minutes, finish_after_minutes, require_inspection, hk_show_name,
  payment_qr_image_id, upi_id, payee_name, gstin, tax_food_pct::float AS tax_food_pct, tax_vehicle_pct::float AS tax_vehicle_pct,
  tax_other_pct::float AS tax_other_pct, restaurant_open, restaurant_close, table_booking_minutes, review_url`;
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM, e.g. 22:00');

// GET /api/staff/hotel  -> the hotel's name for the staff screens (set on the owner page).
router.get('/hotel', async (req, res) => {
  const { rows: [h] } = await query('SELECT name FROM hotels WHERE id = $1', [req.user.hotelId]);
  res.json({ name: h?.name ?? '' });
});

// GET /api/staff/subscription  -> the front desk's renewal reminder.
// Read-only: only Signmozo changes the subscription (owner page).
router.get('/subscription', async (req, res) => res.json(await renewalInfo(req.user.hotelId)));

async function renewalInfo(hotelId) {
  const sub = await subscriptionOf(hotelId);
  const { rows: [plan] } = await query(
    'SELECT h.max_rooms, (SELECT count(*)::int FROM rooms r WHERE r.hotel_id = h.id) AS rooms FROM hotels h WHERE h.id = $1',
    [hotelId],
  );
  return {
    status: sub.status, paidUntil: sub.paidUntil, daysLeft: sub.daysLeft, graceDays: sub.graceDays,
    maxRooms: plan.max_rooms, roomsUsed: plan.rooms,
  };
}

// The lists behind the menu badges, and who may see them: the same rules as their own addresses.
const DESK = ['admin', 'reception'];
const HOUSEKEEPING = [...HK_ASSIGNERS, 'housekeeping'];
const START = {
  hotel: { load: async (u) => (await query('SELECT name FROM hotels WHERE id = $1', [u.hotelId])).rows[0] },
  subscription: { roles: DESK, load: (u) => renewalInfo(u.hotelId) },
  conversations: { roles: DESK, load: (u) => listConversations(u.hotelId) },
  payments: { roles: DESK, load: (u) => pendingPayments(u.hotelId) },
  tasks: { load: (u) => listRequests(u.hotelId, { status: 'open', department: departmentOf(u) ?? null, user: u }) },
  late: { load: (u) => listLate(u) },
  orders: { roles: [...DESK, 'kitchen'], load: (u) => listOrders(u.hotelId, { active: true }) },
  rooms: { roles: HOUSEKEEPING, load: (u) => listHkRooms(u.hotelId) },
  hk: { roles: HOUSEKEEPING, load: (u) => hkSetupFor(u) },
};

// GET /api/staff/start?lists=orders,late  -> several lists in one request (all of them without ?lists).
// A list this role may not see is left out, and so is one that failed.
router.get('/start', async (req, res) => {
  const { lists } = z.object({ lists: z.string().max(200).optional() }).parse(req.query);
  const wanted = lists ? lists.split(',') : Object.keys(START);
  const names = Object.keys(START).filter((n) => wanted.includes(n) && (!START[n].roles || START[n].roles.includes(req.user.role)));
  const done = await Promise.allSettled(names.map((n) => START[n].load(req.user)));
  const out = {};
  done.forEach((r, i) => {
    if (r.status === 'fulfilled') out[names[i]] = r.value;
    else console.error(`[start] ${names[i]}:`, r.reason.message);
  });
  if (names.length && !Object.keys(out).length) throw done[0].reason;
  res.json(out);
});

router.get('/settings', desk, async (req, res) => {
  const { rows: [hotel] } = await query(`SELECT ${SETTINGS_COLUMNS} FROM hotels WHERE id = $1`, [req.user.hotelId]);
  res.json(hotel);
});

// How each setting is called in the history.
const SETTING_LABELS = {
  name: 'Hotel name', address: 'Address', phone: 'Phone', autopilot_mode: 'Autopilot', night_start: 'Night starts', night_end: 'Night ends', timezone: 'Time zone',
  escalate_after_minutes: 'Late if not accepted (minutes)', finish_after_minutes: 'Late if not finished (minutes)', require_inspection: 'Rooms are checked after cleaning', hk_show_name: 'Guests see the housekeeper\'s name',
  payment_qr_image_id: 'QR picture', upi_id: 'UPI ID', payee_name: 'Name on UPI', gstin: 'GSTIN',
  tax_food_pct: 'GST on food', tax_vehicle_pct: 'GST on vehicles', tax_other_pct: 'GST on other items',
  restaurant_open: 'Restaurant opens', restaurant_close: 'Restaurant closes', table_booking_minutes: 'Table booking (minutes)', review_url: 'Google review link',
};
const settingText = (key, v) => (key === 'payment_qr_image_id' ? (v ? 'added' : 'none') : v === true ? 'yes' : v === false ? 'no' : v === '' || v == null ? 'none' : String(v));

// Every field is optional: only the ones sent are changed.
const taxPct = z.number().min(0).max(50);
const settingsSchema = z.object({
  name: z.string().trim().min(1).max(100),
  address: z.string().trim().max(200),
  phone: guestPhone,
  autopilot_mode: z.enum(['always', 'night', 'off']),
  night_start: hhmm,
  night_end: hhmm,
  timezone: z.string().trim().max(60).refine((tz) => {
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
  }, 'unknown time zone'),
  escalate_after_minutes: z.number().int().min(1).max(240),
  finish_after_minutes: z.number().int().min(1).max(1440),
  require_inspection: z.boolean(),
  hk_show_name: z.boolean(),
  // How guests pay: the hotel's UPI ID (the app makes the QR with the exact amount). An uploaded
  // QR picture is only used while there is no UPI ID.
  payment_qr_image_id: z.number().int().positive().nullable(),
  upi_id: z.string().trim().max(100).regex(/^$|^[\w.-]{2,256}@[a-zA-Z0-9.-]{2,64}$/, 'a UPI ID looks like hotelname@okaxis'),
  payee_name: z.string().trim().max(100),
  gstin: z.string().trim().toUpperCase().regex(/^$|^[0-9A-Z]{15}$/, 'a GSTIN has 15 letters and digits'),
  tax_food_pct: taxPct,
  tax_vehicle_pct: taxPct,
  tax_other_pct: taxPct,
  restaurant_open: hhmm,
  restaurant_close: hhmm,
  table_booking_minutes: z.number().int().min(30).max(300),
  // The hotel's Google review link: guests are asked to rate the hotel there after checkout.
  review_url: z.string().trim().max(500).regex(/^$|^https:\/\/\S+$/, 'paste the full Google review link, starting with https://'),
}).partial();

router.put('/settings', requireAdmin, async (req, res) => {
  const s = settingsSchema.parse(req.body);
  if (s.payment_qr_image_id) {
    const { rows: [img] } = await query('SELECT 1 FROM images WHERE id = $1 AND hotel_id = $2', [s.payment_qr_image_id, req.user.hotelId]);
    if (!img) throw new HttpError(400, 'QR picture not found. Please upload it again.');
  }
  const fields = Object.keys(s).filter((key) => s[key] !== undefined); // keys were checked by the schema above
  const read = async () => (await query(`SELECT ${SETTINGS_COLUMNS} FROM hotels WHERE id = $1`, [req.user.hotelId])).rows[0];
  const old = await read();
  if (fields.length) {
    await query(
      `UPDATE hotels SET ${fields.map((key, i) => `${key} = $${i + 2}`).join(', ')} WHERE id = $1`,
      [req.user.hotelId, ...fields.map((key) => s[key])],
    );
  }
  const hotel = await read();
  const changed = fields.filter((key) => old[key] !== hotel[key]);
  if (changed.length) {
    await recordWork(req, 'settings', 'Settings changed',
      changed.map((key) => `${SETTING_LABELS[key]}: ${key === 'payment_qr_image_id' && old[key] && hotel[key] ? 'changed' : `${settingText(key, old[key])} to ${settingText(key, hotel[key])}`}`).join('; '));
  }
  res.json(hotel);
});

// ---------- Staff accounts (admin) ----------

const USER_COLUMNS = 'id, name, email AS login, role, floors, active, duty, created_at';

router.get('/users', requireAdmin, async (req, res) => {
  const { rows } = await query(`SELECT ${USER_COLUMNS} FROM staff WHERE hotel_id = $1 ORDER BY active DESC, role, name`, [req.user.hotelId]);
  res.json(rows);
});

// POST /api/staff/users  { name, login, password, role, floors }
router.post('/users', requireAdmin, async (req, res) => {
  const u = z.object({
    name: z.string().trim().min(1).max(100),
    login: loginId,
    password: z.string().min(8).max(200),
    role: z.enum(ALL_ROLES).default('reception'),
    floors: floorsList,
  }).parse(req.body);
  try {
    const { rows: [user] } = await query(
      `INSERT INTO staff (hotel_id, name, email, password_hash, role, floors) VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING ${USER_COLUMNS}`,
      [req.user.hotelId, u.name, u.login, await bcrypt.hash(u.password, 10), u.role, u.floors.replace(/\s+/g, '')],
    );
    await recordWork(req, 'team', 'Staff added', `${user.name}, ${user.role}`);
    res.status(201).json(user);
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'That login ID is already taken');
    throw err;
  }
});

// PATCH /api/staff/users/:id  { name?, active?, role?, password?, floors? }
router.patch('/users/:id', requireAdmin, async (req, res) => {
  const u = z.object({
    name: z.string().trim().min(1).max(100).optional(),
    active: z.boolean().optional(),
    role: z.enum(ALL_ROLES).optional(),
    password: z.string().min(8).max(200).optional(),
    floors: floorsList.optional(),
  }).parse(req.body);
  const userId = id.parse(req.params.id);
  if (userId === req.user.id && (u.active === false || (u.role && u.role !== 'admin'))) {
    throw new HttpError(400, 'You cannot disable or demote yourself');
  }
  const { rows: [old] } = await query('SELECT name, active, role, floors FROM staff WHERE id = $1 AND hotel_id = $2', [userId, req.user.hotelId]);
  const before = await housekeepingSetup(req.user.hotelId);
  if (!old) throw notFound('Staff member not found');
  const { rows: [user] } = await query(
    `UPDATE staff SET
       name = COALESCE($3, name),
       active = COALESCE($4, active),
       role = COALESCE($5, role),
       password_hash = COALESCE($6, password_hash),
       floors = COALESCE($7, floors)
     WHERE id = $1 AND hotel_id = $2
     RETURNING ${USER_COLUMNS}`,
    [userId, req.user.hotelId, u.name ?? null, u.active ?? null, u.role ?? null,
      u.password ? await bcrypt.hash(u.password, 10) : null, u.floors?.replace(/\s+/g, '') ?? null],
  );
  if (!user) throw notFound('Staff member not found');
  const changes = [
    user.name !== old.name && `was ${old.name}`,
    user.role !== old.role && `${old.role} to ${user.role}`,
    user.active !== old.active && (user.active ? 'login switched on' : 'login switched off'),
    user.floors !== old.floors && `floors ${user.floors || 'none'}`,
    u.password && 'new password',
  ].filter(Boolean);
  if (changes.length) await recordWork(req, 'team', 'Staff changed', [user.name, ...changes].join(', '));
  if (userId !== req.user.id) {
    if (!user.active && old.active) endStaffSessions(req.user.hotelId, userId, 'Your login was switched off.');
    else if (u.password) endStaffSessions(req.user.hotelId, userId, 'Your password was changed. Please log in again.');
    else if (user.role !== old.role) endStaffSessions(req.user.hotelId, userId, 'Your job was changed. Please log in again.');
  }
  // A housekeeper who left (or changed job) hands their unfinished rooms to the others.
  if (!user.active || user.role !== 'housekeeping') {
    await reassignRoomsOf(req.user.hotelId, user.id);
    if (old.role === 'housekeeping') await releaseJobsOf(req.user.hotelId, user.id, user.name, { gone: true });
  }
  // Manual needs a manager: when the last one leaves, waiting jobs go to the housekeepers.
  if ((await housekeepingSetup(req.user.hotelId)).manual !== before.manual) await handOverWaiting(req.user.hotelId);
  res.json(user);
});

export default router;
