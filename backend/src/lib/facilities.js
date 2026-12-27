// Swimming pool, gym and spa slots for hotel guests. The front desk lists each one with
// its hours, slot length, how many guests fit at a time and a price per person (0 = free).
// A booking is confirmed at once while there is space; a price goes on the room bill.
import { query, transaction } from '../db/pool.js';
import { broadcastMessage, saveMessage } from './chat.js';
import { emitOps } from './realtime.js';
import { HttpError, notFound } from './errors.js';
import { record } from './history.js';
import { addCharge, billChanged, chargeHasPayment, rupees, voidChargeFor } from './billing.js';
import { checkBookable, formatMoment, formatTime, hhmmOf, localSql, minutesOf } from './hoteltime.js';

export const FACILITY_KINDS = ['pool', 'gym', 'spa'];
export const FACILITY_BOOKING_STATUSES = ['confirmed', 'arrived', 'completed', 'cancelled', 'no_show'];
const MAX_UPCOMING_PER_STAY = 10;
const LEAD_MINUTES = 5;
const BLOCKING = ['confirmed', 'arrived']; // these take up space
const NEXT = {
  confirmed: ['arrived', 'completed', 'no_show', 'cancelled'], arrived: ['completed', 'confirmed'],
  no_show: ['confirmed', 'cancelled'], completed: ['arrived'], cancelled: [],
};
const COLUMNS = 'id, kind, name, note, open_time, close_time, slot_minutes, capacity, price_paise, active';

const toFacility = (f) => ({
  id: f.id, kind: f.kind, name: f.name, note: f.note, open: f.open_time, close: f.close_time,
  minutes: f.slot_minutes, capacity: f.capacity, pricePaise: f.price_paise, active: f.active,
});

// ---------- The list (front desk) ----------

export async function listFacilities(hotelId, { onlyActive = false } = {}) {
  const { rows } = await query(
    `SELECT ${COLUMNS} FROM facilities WHERE hotel_id = $1 AND NOT archived AND (active OR NOT $2)
      ORDER BY array_position(ARRAY['pool','gym','spa'], kind), name, id`,
    [hotelId, onlyActive],
  );
  return rows.map(toFacility);
}

/** Minutes from opening to closing. The same time twice means open day and night. */
function openMinutes(open, close) {
  const length = minutesOf(close) - minutesOf(open);
  return length <= 0 ? length + 1440 : length;
}

export async function saveFacility(hotelId, f, facilityId = null) {
  if (openMinutes(f.open, f.close) < f.minutes) throw new HttpError(400, 'One slot is longer than the opening hours.');
  const values = [f.kind, f.name, f.note, f.open, f.close, f.minutes, f.capacity, f.pricePaise, f.active];
  const { rows: [row] } = facilityId
    ? await query(
      `UPDATE facilities SET kind=$3, name=$4, note=$5, open_time=$6, close_time=$7, slot_minutes=$8, capacity=$9, price_paise=$10, active=$11
        WHERE id = $1 AND hotel_id = $2 AND NOT archived RETURNING ${COLUMNS}`,
      [facilityId, hotelId, ...values],
    )
    : await query(
      `INSERT INTO facilities (hotel_id, kind, name, note, open_time, close_time, slot_minutes, capacity, price_paise, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${COLUMNS}`,
      [hotelId, ...values],
    );
  if (!row) throw notFound('Not found. Please refresh.');
  return toFacility(row);
}

/** A pool, a gym and a spa to start with. Switched off, so guests see them only after the hotel checks them. */
export async function addSampleFacilities(hotelId) {
  if ((await listFacilities(hotelId)).length) throw new HttpError(409, 'You already have a pool, gym or spa in the list.');
  const base = { note: '', active: false };
  const samples = [
    { kind: 'pool', name: 'Swimming pool', open: '07:00', close: '19:00', minutes: 60, capacity: 15, pricePaise: 0 },
    { kind: 'gym', name: 'Gym', open: '06:00', close: '22:00', minutes: 60, capacity: 8, pricePaise: 0 },
    { kind: 'spa', name: 'Spa massage', open: '10:00', close: '20:00', minutes: 60, capacity: 2, pricePaise: 150_000 },
  ];
  for (const s of samples) await saveFacility(hotelId, { ...base, ...s });
  return listFacilities(hotelId);
}

/** Removes it from the list (kept for old bills). Not while it has upcoming bookings. */
export async function archiveFacility(hotelId, facilityId) {
  return transaction(async (db) => {
    const gone = await lockFacility(db, hotelId, facilityId);
    const { rows: [busy] } = await db.query(
      'SELECT 1 FROM facility_bookings WHERE facility_id = $1 AND status = ANY($2) AND ends_at > now() LIMIT 1', [facilityId, BLOCKING],
    );
    if (busy) throw new HttpError(409, 'This has upcoming bookings. Cancel them first, or switch it off.');
    await db.query('UPDATE facilities SET archived = true WHERE id = $1', [facilityId]);
    return gone;
  });
}

// ---------- Time slots ----------

/** Locking the row makes two guests booking the last place take turns. */
async function lockFacility(db, hotelId, facilityId) {
  const { rows: [f] } = await db.query(
    `SELECT ${COLUMNS} FROM facilities WHERE id = $1 AND hotel_id = $2 AND NOT archived FOR UPDATE`, [facilityId, hotelId],
  );
  if (!f) throw notFound('Not found. Please refresh.');
  return f;
}

/** Every start time on a date, as real moments. Closing after midnight works too. */
async function daySlots(db, hotelId, f, date) {
  const { rows: [h] } = await db.query(
    'SELECT timezone, (($2::date + $3::time) AT TIME ZONE timezone) AS open_at FROM hotels WHERE id = $1', [hotelId, date, f.open_time],
  );
  const slots = [];
  for (let m = 0; m + f.slot_minutes <= openMinutes(f.open_time, f.close_time); m += f.slot_minutes) {
    const at = new Date(h.open_at.getTime() + m * 60_000);
    slots.push({ time: hhmmOf(minutesOf(f.open_time) + m), at, end: new Date(at.getTime() + f.slot_minutes * 60_000) });
  }
  return { timezone: h.timezone, slots };
}

async function bookingsBetween(db, facilityId, from, to, exceptId = 0) {
  const { rows } = await db.query(
    `SELECT starts_at, ends_at, people FROM facility_bookings
      WHERE facility_id = $1 AND status = ANY($2) AND starts_at < $4 AND ends_at > $3 AND id <> $5`,
    [facilityId, BLOCKING, from, to, exceptId],
  );
  return rows;
}
const placesLeft = (f, bookings, start, end) => Math.max(0, f.capacity
  - bookings.filter((b) => b.starts_at < end && b.ends_at > start).reduce((n, b) => n + b.people, 0));

/** For guests: each start time that day and how many places are left (0 when it is over). */
export async function facilitySlots(hotelId, facilityId, date) {
  const { rows: [f] } = await query(
    `SELECT ${COLUMNS} FROM facilities WHERE id = $1 AND hotel_id = $2 AND active AND NOT archived`, [facilityId, hotelId],
  );
  if (!f) throw notFound('This is not open for booking right now.');
  const { slots } = await daySlots({ query }, hotelId, f, date);
  const bookings = await bookingsBetween({ query }, f.id, slots[0].at, slots.at(-1).end);
  const earliest = Date.now() + LEAD_MINUTES * 60_000;
  return { slots: slots.map((s) => ({ time: s.time, left: s.at.getTime() < earliest ? 0 : placesLeft(f, bookings, s.at, s.end) })) };
}

// ---------- Bookings ----------

const BOOKING_SELECT = `
  SELECT b.id, b.facility_id, b.stay_id, b.starts_at, b.ends_at, b.people, b.note, b.price_paise, b.status, b.created_at,
         f.kind, f.name, r.number AS room_number, s.guest_name,
         ${localSql('b.starts_at', 'h.timezone')} AS start_local, ${localSql('b.ends_at', 'h.timezone')} AS end_local
    FROM facility_bookings b
    JOIN facilities f ON f.id = b.facility_id
    JOIN stays s ON s.id = b.stay_id
    JOIN rooms r ON r.id = s.room_id
    JOIN hotels h ON h.id = b.hotel_id`;

const toBooking = (b) => ({
  id: b.id, facilityId: b.facility_id, kind: b.kind, name: b.name, stayId: b.stay_id, roomNumber: b.room_number, guestName: b.guest_name,
  startsAt: b.starts_at, endsAt: b.ends_at, startLocal: b.start_local, endLocal: b.end_local,
  people: b.people, pricePaise: b.price_paise, status: b.status, note: b.note, createdAt: b.created_at,
});

async function getBooking(hotelId, bookingId) {
  const { rows: [b] } = await query(`${BOOKING_SELECT} WHERE b.id = $1 AND b.hotel_id = $2`, [bookingId, hotelId]);
  return b ? toBooking(b) : null;
}

/** Bookings on a date (hotel time) for the front desk, or all of one guest's bookings. */
export async function listFacilityBookings(hotelId, { date = null, stayId = null } = {}) {
  const { rows } = await query(
    `${BOOKING_SELECT}
      WHERE b.hotel_id = $1
        AND ($2::int IS NULL OR b.stay_id = $2)
        AND ($3::date IS NULL OR (b.starts_at AT TIME ZONE h.timezone)::date = $3::date)
      ORDER BY ${stayId ? 'b.starts_at DESC' : 'b.starts_at, f.name, b.id'}
      LIMIT 500`,
    [hotelId, stayId, date],
  );
  return rows.map(toBooking);
}

async function tellGuest(hotelId, stayId, text) {
  broadcastMessage(hotelId, await saveMessage({ stayId, sender: 'system', body: text }));
}

export async function bookFacility({ hotelId, stayId, facilityId, date, time, people, note = '' }) {
  const made = await transaction(async (db) => {
    const f = await lockFacility(db, hotelId, facilityId);
    if (!f.active) throw new HttpError(409, `${f.name} is not open for booking right now.`);
    const { timezone, slots } = await daySlots(db, hotelId, f, date);
    const slot = slots.find((s) => s.time === time);
    if (!slot) throw new HttpError(400, 'Please pick one of the times shown.');
    checkBookable(slot.at, { leadMinutes: LEAD_MINUTES });
    if (people > f.capacity) throw new HttpError(409, `${f.name} takes up to ${f.capacity} at a time. Please message the front desk.`);
    const left = placesLeft(f, await bookingsBetween(db, f.id, slot.at, slot.end), slot.at, slot.end);
    if (people > left) {
      throw new HttpError(409, left ? `Only ${left} ${left === 1 ? 'place is' : 'places are'} left at this time.` : 'Sorry, this time is full. Please pick another time.');
    }
    const { rows: [{ count, same }] } = await db.query(
      `SELECT count(*)::int AS count, (count(*) FILTER (WHERE facility_id = $3 AND starts_at = $4))::int AS same
         FROM facility_bookings WHERE stay_id = $1 AND status = ANY($2) AND ends_at > now()`,
      [stayId, BLOCKING, f.id, slot.at],
    );
    if (same) throw new HttpError(409, 'You already booked this time. Cancel it first to change the number of people.');
    if (count >= MAX_UPCOMING_PER_STAY) throw new HttpError(409, `You already have ${count} upcoming bookings. Please contact the front desk.`);

    const price = f.price_paise * people;
    const { rows: [booking] } = await db.query(
      `INSERT INTO facility_bookings (hotel_id, facility_id, stay_id, starts_at, ends_at, people, note, price_paise)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [hotelId, f.id, stayId, slot.at, slot.end, people, note, price],
    );
    const when = `${formatMoment(slot.at, timezone)} – ${formatTime(slot.end, timezone, slot.at)}`;
    const what = `${f.name} for ${people}, ${when}`;
    const charge = price ? await addCharge({
      db, hotelId, stayId, kind: 'facility', description: what.slice(0, 300), amountPaise: price, facilityBookingId: booking.id,
    }) : null;
    await record({ db, hotelId, stayId, byGuest: true, action: `${f.name} booked`, detail: `${people} ${people === 1 ? 'person' : 'people'}, ${when}${price ? `, ${rupees(price)}` : ''}` });
    return { id: booking.id, what, charge };
  });

  const booking = await getBooking(hotelId, made.id);
  const tax = made.charge?.tax_paise ? ` + GST ${rupees(made.charge.tax_paise)}` : '';
  await tellGuest(hotelId, stayId, `Booked: ${made.what}.${made.charge ? ` ${rupees(made.charge.amount_paise)}${tax} added to your room bill.` : ''}`);
  emitOps(hotelId, null, 'facility:booked', booking, stayId);
  if (made.charge) billChanged(hotelId, stayId);
  return booking;
}

/** Guests can cancel their own unpaid booking before it starts; the front desk can change any status. */
export async function setFacilityBookingStatus(hotelId, bookingId, status, { byGuestStayId = null, staffId = null } = {}) {
  const found = await getBooking(hotelId, bookingId);
  if (!found || (byGuestStayId && found.stayId !== byGuestStayId)) throw notFound('Booking not found');
  const changed = await transaction(async (db) => {
    const { rows: [f] } = await db.query('SELECT capacity FROM facilities WHERE id = $1 FOR UPDATE', [found.facilityId]);
    const { rows: [now] } = await db.query('SELECT status FROM facility_bookings WHERE id = $1', [bookingId]); // may have changed while we waited
    if (now.status === status) return false;
    if (byGuestStayId) {
      if (status !== 'cancelled' || now.status !== 'confirmed') throw new HttpError(409, 'This booking can no longer be cancelled here. Please message the front desk.');
      if (found.startsAt.getTime() <= Date.now()) throw new HttpError(409, 'This booking has already started. Please contact the front desk.');
      if (await chargeHasPayment(db, 'facility_booking_id', bookingId)) throw new HttpError(409, 'This booking is already paid. Please ask the front desk to cancel it.');
    } else if (!NEXT[now.status].includes(status)) {
      throw new HttpError(409, 'That status change is not allowed.');
    }
    if (BLOCKING.includes(status) && !BLOCKING.includes(now.status)) {
      const others = await bookingsBetween(db, found.facilityId, found.startsAt, found.endsAt, bookingId);
      if (placesLeft(f, others, found.startsAt, found.endsAt) < found.people) throw new HttpError(409, 'Someone else has taken this place in the meantime.');
    }
    await db.query('UPDATE facility_bookings SET status = $2 WHERE id = $1', [bookingId, status]);
    if (status === 'cancelled') await voidChargeFor(db, 'facility_booking_id', bookingId);
    await record({ db, hotelId, stayId: found.stayId, staffId, byGuest: Boolean(byGuestStayId), action: `${found.name} booking ${status.replace('_', '-')}` });
    return true;
  });
  const booking = await getBooking(hotelId, bookingId);
  if (!changed) return booking;
  if (status === 'cancelled') {
    const { rows: [h] } = await query('SELECT timezone FROM hotels WHERE id = $1', [hotelId]);
    await tellGuest(hotelId, booking.stayId,
      `${booking.name} booking for ${formatMoment(booking.startsAt, h.timezone)} was cancelled${byGuestStayId ? '' : ' by the front desk'}.${booking.pricePaise ? ' It has been removed from your bill.' : ''}`);
    if (booking.pricePaise) billChanged(hotelId, booking.stayId);
  }
  emitOps(hotelId, null, 'facility:updated', booking, booking.stayId);
  return booking;
}
