// Signmozo's owner page API (/api/owner): every hotel's subscription.
// Protected by OWNER_PASSWORD, which only Signmozo knows. Hotel admins have no
// access: their staff tokens are refused here, and owner tokens are refused
// everywhere else.
import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import { query, transaction } from '../db/pool.js';
import { HttpError, notFound } from '../lib/errors.js';
import { ownerLoginLimiter } from '../middleware/auth.js';
import { disconnectHotel, endStaffSessions } from '../lib/realtime.js';
import { GRACE_DAYS, HOTEL_ACTIVE, HOTEL_TODAY, STAFF_BLOCKED, statusOf } from '../lib/subscription.js';
import { backupStatus, CHAT_KEEP_HOURS } from '../jobs/retention.js';
import { serviceAccountEmail } from '../lib/googleSheets.js';
import { readCounts } from '../lib/usage.js';

const router = Router();

const sha256 = (text) => crypto.createHash('sha256').update(text).digest();
// Changing OWNER_PASSWORD logs out every owner session.
const passwordVersion = () => sha256(`owner:${config.ownerPassword}`).toString('hex').slice(0, 16);

// The owner page doesn't exist until OWNER_PASSWORD is set (12+ characters).
router.use((_req, _res, next) => {
  if (config.ownerPassword.length < 12) throw notFound();
  next();
});

// POST /api/owner/login  { password }
router.post('/login', ownerLoginLimiter, (req, res) => {
  const { password } = z.object({ password: z.string().trim().max(200) }).parse(req.body);
  if (!crypto.timingSafeEqual(sha256(password), sha256(config.ownerPassword))) {
    throw new HttpError(401, 'Wrong owner password');
  }
  res.json({ token: jwt.sign({ typ: 'owner', pv: passwordVersion() }, config.jwtSecret, { expiresIn: '12h' }) });
});

// Everything below needs an owner login.
router.use((req, _res, next) => {
  const header = req.get('authorization') || '';
  let payload = null;
  try {
    payload = jwt.verify(header.startsWith('Bearer ') ? header.slice(7) : '', config.jwtSecret);
  } catch { /* refused below */ }
  if (payload?.typ !== 'owner' || payload.pv !== passwordVersion()) throw new HttpError(401, 'Please log in again');
  next();
});

// ---------- helpers ----------
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), 'not a real date');
const rupees = z.coerce.number().min(0).max(10_000_000);
// Rooms allowed by the plan; null = no limit.
const roomLimit = z.coerce.number().int().min(1).max(10_000).nullable();
const toPaise = (r) => Math.round(r * 100);
const hotelId = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw notFound('Hotel not found');
  return id;
};

const HOTEL_SELECT = `
  SELECT h.id, h.name, h.created_at::date::text AS created_on, h.paid_until::text AS paid_until, h.suspended,
         h.monthly_fee_paise, h.owner_note, h.max_rooms, h.room_fee_paise, (h.paid_until - ${HOTEL_TODAY}) AS days_left, ${HOTEL_ACTIVE} AS active,
         (SELECT count(*)::int FROM rooms r WHERE r.hotel_id = h.id) AS rooms,
         (SELECT count(*)::int FROM staff s WHERE s.hotel_id = h.id AND s.active) AS staff,
         (SELECT count(*)::int FROM stays st WHERE st.hotel_id = h.id AND st.active) AS guests_in,
         (SELECT s.email FROM staff s WHERE s.hotel_id = h.id AND s.role = 'admin' ORDER BY s.id LIMIT 1) AS admin_login,
         (SELECT max(l.paid_on)::text FROM subscription_log l WHERE l.hotel_id = h.id AND l.kind = 'payment') AS last_paid_on
    FROM hotels h`;

const shape = (r) => ({
  id: r.id,
  name: r.name,
  createdOn: r.created_on,
  paidUntil: r.paid_until,
  suspended: r.suspended,
  monthlyFeeRupees: Number(r.monthly_fee_paise) / 100,
  maxRooms: r.max_rooms,
  roomFeeRupees: Number(r.room_fee_paise) / 100,
  note: r.owner_note,
  daysLeft: r.days_left,
  status: statusOf(r),
  active: r.active,
  rooms: r.rooms,
  staff: r.staff,
  guestsIn: r.guests_in,
  adminLogin: r.admin_login,
  lastPaidOn: r.last_paid_on,
});

async function loadHotel(id, db = { query }) {
  const { rows: [row] } = await db.query(`${HOTEL_SELECT} WHERE h.id = $1`, [id]);
  if (!row) throw notFound('Hotel not found');
  return shape(row);
}

// A hotel that just lost access is cut off right away (open screens too).
const enforce = (hotel) => { if (!hotel.active) disconnectHotel(hotel.id, STAFF_BLOCKED); };

// ---------- routes ----------

// GET /api/owner/hotels
router.get('/hotels', async (_req, res) => {
  const { rows } = await query(`${HOTEL_SELECT} ORDER BY h.name, h.id`);
  const usage = await readCounts();
  const { rows: [{ pending }] } = await query('SELECT count(*)::int AS pending FROM stays WHERE backed_up_at IS NULL');
  res.json({
    graceDays: GRACE_DAYS,
    canSetLogin: true,
    // Requests of each hotel, this month and the last one, for Signmozo's calculations.
    hotels: rows.map((r) => ({ ...shape(r), usage: { ...usage(r.id), rooms: r.rooms } })),
    // Guest list copy in Google Sheets (jobs/retention.js).
    backup: { ...backupStatus, pending, serviceAccount: serviceAccountEmail, chatKeepHours: CHAT_KEEP_HOURS },
  });
});

// POST /api/owner/hotels  -> new hotel + its first admin login
router.post('/hotels', async (req, res) => {
  const b = z.object({
    name: z.string().trim().min(2).max(120),
    adminName: z.string().trim().min(1).max(100).default('Admin'),
    adminLogin: z.string().trim().toLowerCase().regex(/^[a-z0-9._@+-]{3,100}$/, 'use 3-100 letters, digits, dots or @'),
    adminPassword: z.string().min(8).max(200),
    monthlyFeeRupees: rupees.default(0),
    maxRooms: roomLimit.default(null),
    roomFeeRupees: rupees.default(0),
    paidUntil: date.nullable(),
    note: z.string().trim().max(500).default(''),
  }).parse(req.body);

  const hash = await bcrypt.hash(b.adminPassword, 10);
  let id;
  try {
    id = await transaction(async (db) => {
      const { rows: [h] } = await db.query(
        `INSERT INTO hotels (name, paid_until, monthly_fee_paise, owner_note, max_rooms, room_fee_paise)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [b.name, b.paidUntil, toPaise(b.monthlyFeeRupees), b.note, b.maxRooms, toPaise(b.roomFeeRupees)],
      );
      await db.query(
        `INSERT INTO staff (hotel_id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, 'admin')`,
        [h.id, b.adminName, b.adminLogin, hash],
      );
      await db.query(
        `INSERT INTO subscription_log (hotel_id, kind, note, new_paid_until) VALUES ($1, 'created', $2, $3)`,
        [h.id, `Hotel created, admin login ${b.adminLogin}, ${b.maxRooms ? `${b.maxRooms} rooms allowed` : 'no room limit'}`, b.paidUntil],
      );
      return h.id;
    });
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'That admin login is already used by another account');
    throw err;
  }
  res.status(201).json(await loadHotel(id));
});

// POST /api/owner/hotels/:id/payments  { amountRupees, months, paidOn, reference, note }
// Paid on time: months are added to the current end date. Paid after it
// ended: months count from the payment date.
router.post('/hotels/:id/payments', async (req, res) => {
  const id = hotelId(req);
  const p = z.object({
    amountRupees: rupees,
    months: z.coerce.number().int().min(1).max(36),
    paidOn: date,
    reference: z.string().trim().max(100).default(''),
    note: z.string().trim().max(500).default(''),
  }).parse(req.body);

  const hotel = await transaction(async (db) => {
    const { rows: [cur] } = await db.query('SELECT paid_until::text AS paid_until FROM hotels WHERE id = $1 FOR UPDATE', [id]);
    if (!cur) throw notFound('Hotel not found');
    const { rows: [{ next }] } = await db.query(
      `SELECT (GREATEST(COALESCE($1::date, $2::date), $2::date) + make_interval(months => $3))::date::text AS next`,
      [cur.paid_until, p.paidOn, p.months],
    );
    await db.query('UPDATE hotels SET paid_until = $2 WHERE id = $1', [id, next]);
    await db.query(
      `INSERT INTO subscription_log (hotel_id, kind, amount_paise, months, paid_on, reference, note, prev_paid_until, new_paid_until)
       VALUES ($1, 'payment', $2, $3, $4, $5, $6, $7, $8)`,
      [id, toPaise(p.amountRupees), p.months, p.paidOn, p.reference, p.note, cur.paid_until, next],
    );
    return loadHotel(id, db);
  });
  res.status(201).json(hotel);
});

// PATCH /api/owner/hotels/:id  { name?, monthlyFeeRupees?, note?, paidUntil?, suspended?, reason? }
router.patch('/hotels/:id', async (req, res) => {
  const id = hotelId(req);
  const b = z.object({
    name: z.string().trim().min(2).max(120).optional(),
    monthlyFeeRupees: rupees.optional(),
    maxRooms: roomLimit.optional(),
    roomFeeRupees: rupees.optional(),
    note: z.string().trim().max(500).optional(),
    paidUntil: date.nullable().optional(),
    suspended: z.boolean().optional(),
    reason: z.string().trim().max(500).default(''),
  }).parse(req.body);

  const hotel = await transaction(async (db) => {
    const { rows: [cur] } = await db.query(
      'SELECT paid_until::text AS paid_until, suspended, max_rooms, room_fee_paise, monthly_fee_paise FROM hotels WHERE id = $1 FOR UPDATE', [id],
    );
    if (!cur) throw notFound('Hotel not found');
    const sets = [];
    const vals = [id];
    const set = (col, val) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
    if (b.name !== undefined) set('name', b.name);
    if (b.monthlyFeeRupees !== undefined) set('monthly_fee_paise', toPaise(b.monthlyFeeRupees));
    if (b.note !== undefined) set('owner_note', b.note);
    if (b.roomFeeRupees !== undefined) set('room_fee_paise', toPaise(b.roomFeeRupees));
    // Plan changes (rooms allowed, price) go in the history for billing.
    const plan = [];
    if (b.maxRooms !== undefined && b.maxRooms !== cur.max_rooms) {
      set('max_rooms', b.maxRooms);
      plan.push(`Rooms allowed ${cur.max_rooms ?? 'no limit'} → ${b.maxRooms ?? 'no limit'}`);
    }
    if (b.roomFeeRupees !== undefined && toPaise(b.roomFeeRupees) !== Number(cur.room_fee_paise)) {
      plan.push(`Price per room ₹${Number(cur.room_fee_paise) / 100} → ₹${b.roomFeeRupees}`);
    }
    if (b.monthlyFeeRupees !== undefined && toPaise(b.monthlyFeeRupees) !== Number(cur.monthly_fee_paise)) {
      plan.push(`Monthly fee ₹${Number(cur.monthly_fee_paise) / 100} → ₹${b.monthlyFeeRupees}`);
    }
    if (plan.length) {
      await db.query(
        `INSERT INTO subscription_log (hotel_id, kind, note, prev_paid_until, new_paid_until) VALUES ($1, 'plan_change', $2, $3, $3)`,
        [id, [plan.join(' · '), b.reason].filter(Boolean).join(' · '), cur.paid_until],
      );
    }
    if (b.paidUntil !== undefined && b.paidUntil !== cur.paid_until) {
      set('paid_until', b.paidUntil);
      await db.query(
        `INSERT INTO subscription_log (hotel_id, kind, note, prev_paid_until, new_paid_until) VALUES ($1, 'date_change', $2, $3, $4)`,
        [id, b.reason, cur.paid_until, b.paidUntil],
      );
    }
    if (b.suspended !== undefined && b.suspended !== cur.suspended) {
      set('suspended', b.suspended);
      await db.query(
        `INSERT INTO subscription_log (hotel_id, kind, note, prev_paid_until, new_paid_until) VALUES ($1, $2, $3, $4, $4)`,
        [id, b.suspended ? 'suspended' : 'resumed', b.reason, cur.paid_until],
      );
    }
    if (sets.length) await db.query(`UPDATE hotels SET ${sets.join(', ')} WHERE id = $1`, vals);
    return loadHotel(id, db);
  });
  enforce(hotel);
  res.json(hotel);
});

// PUT /api/owner/hotels/:id/login  { login, password? }
// A new login name or password for the hotel's admin, for example when they forgot it.
router.put('/hotels/:id/login', async (req, res) => {
  const id = hotelId(req);
  const b = z.object({
    login: z.string().trim().toLowerCase().regex(/^[a-z0-9._@+-]{3,100}$/, 'use 3-100 letters, digits, dots or @'),
    password: z.string().min(8).max(200).optional(),
  }).parse(req.body);
  const hash = b.password ? await bcrypt.hash(b.password, 10) : null;
  let adminId;
  try {
    adminId = await transaction(async (db) => {
      // The same admin as the one the owner page shows.
      const { rows: [me] } = await db.query("SELECT id, email FROM staff WHERE hotel_id = $1 AND role = 'admin' ORDER BY id LIMIT 1 FOR UPDATE", [id]);
      if (!me) throw notFound('Hotel not found');
      await db.query(
        `UPDATE staff SET email = $2, active = true, password_hash = COALESCE($3, password_hash)
          WHERE id = $1`,
        [me.id, b.login, hash],
      );
      const what = [b.login !== me.email && `Admin login ${me.email} → ${b.login}`, hash && 'New admin password'].filter(Boolean).join(' · ');
      if (what) {
        await db.query(
          `INSERT INTO subscription_log (hotel_id, kind, note, prev_paid_until, new_paid_until)
           SELECT id, 'plan_change', $2, paid_until, paid_until FROM hotels WHERE id = $1`,
          [id, what],
        );
      }
      return me.id;
    });
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'That admin login is already used by another account');
    throw err;
  }
  if (hash) endStaffSessions(id, adminId, 'Your password was changed. Please log in again.');
  res.json({ ok: true, adminId });
});

const LOG_SELECT = `
  SELECT l.id, l.hotel_id, h.name AS hotel_name, l.kind, l.amount_paise, l.months, l.paid_on::text AS paid_on,
         l.reference, l.note, l.prev_paid_until::text AS prev_paid_until, l.new_paid_until::text AS new_paid_until,
         to_char(l.created_at AT TIME ZONE h.timezone, 'YYYY-MM-DD HH24:MI') AS recorded_at
    FROM subscription_log l JOIN hotels h ON h.id = l.hotel_id`;

// GET /api/owner/hotels/:id/log
router.get('/hotels/:id/log', async (req, res) => {
  const { rows } = await query(`${LOG_SELECT} WHERE l.hotel_id = $1 ORDER BY l.created_at DESC, l.id DESC`, [hotelId(req)]);
  res.json(rows.map((r) => ({ ...r, amountRupees: Number(r.amount_paise) / 100 })));
});

// GET /api/owner/log.csv[?hotel=<id>]  -> opens in Excel
const KIND_LABEL = {
  created: 'Hotel created', payment: 'Payment', date_change: 'Date changed', suspended: 'Suspended', resumed: 'Resumed', plan_change: 'Plan changed',
};
// Quotes every cell; a leading = + - @ is neutralised so Excel never runs it as a formula.
const cell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

router.get('/log.csv', async (req, res) => {
  const only = req.query.hotel ? Number(req.query.hotel) : null;
  const { rows } = await query(
    `${LOG_SELECT} ${only ? 'WHERE l.hotel_id = $1' : ''} ORDER BY l.created_at, l.id`,
    only ? [only] : [],
  );
  const head = ['Recorded at', 'Hotel', 'Type', 'Amount (Rs)', 'Months', 'Paid on', 'Reference', 'Previous end date', 'New end date', 'Note'];
  const lines = rows.map((r) => [
    r.recorded_at, r.hotel_name, KIND_LABEL[r.kind] || r.kind, r.kind === 'payment' ? (Number(r.amount_paise) / 100).toFixed(2) : '',
    r.months || '', r.paid_on, r.reference, r.prev_paid_until, r.new_paid_until, r.note,
  ].map(cell).join(','));
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="hotel-concierge-payments.csv"',
    'Cache-Control': 'no-store',
  });
  // The BOM makes Excel read ₹ and Hindi names correctly.
  res.send(`﻿${[head.map(cell).join(','), ...lines].join('\r\n')}\r\n`);
});

export default router;
