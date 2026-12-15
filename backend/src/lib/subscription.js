// Hotel subscriptions: is this hotel allowed to use the service right now?
//
// A hotel works while it is not suspended and today (in the hotel's own time
// zone) is on or before paid_until + the grace period. paid_until NULL means
// no end date. Signmozo changes these on the owner page (routes/owner.js);
// the hotel's own staff can never change them.
import { query } from '../db/pool.js';

const int = (value, fallback, min, max) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Days a hotel keeps working after its paid_until date. */
export const GRACE_DAYS = int(process.env.SUBSCRIPTION_GRACE_DAYS, 3, 0, 30);
/** The front desk sees a reminder this many days before paid_until. */
export const WARN_DAYS = 7;

// SQL pieces. They expect the hotels table to be aliased as "h".
export const HOTEL_TODAY = '(now() AT TIME ZONE h.timezone)::date';
export const HOTEL_ACTIVE = `(NOT h.suspended AND (h.paid_until IS NULL OR ${HOTEL_TODAY} <= h.paid_until + ${GRACE_DAYS}))`;

export const STAFF_BLOCKED = 'Hotel Concierge is paused for this hotel. Please contact Signmozo to renew the service.';
export const GUEST_BLOCKED = 'This service is temporarily unavailable. Please contact the front desk.';

/** Turns a hotel row (suspended, paid_until, days_left) into a status the screens can show. */
export function statusOf(row) {
  if (row.suspended) return 'suspended';
  if (row.paid_until == null) return 'no_end_date';
  const left = Number(row.days_left);
  if (left < -GRACE_DAYS) return 'expired';
  if (left < 0) return 'grace';
  if (left <= WARN_DAYS) return 'expiring';
  return 'active';
}

/** Subscription details of one hotel, dates as YYYY-MM-DD text. */
export async function subscriptionOf(hotelId, db = { query }) {
  const { rows: [row] } = await db.query(
    `SELECT h.suspended, h.paid_until::text AS paid_until, (h.paid_until - ${HOTEL_TODAY}) AS days_left,
            ${HOTEL_TODAY}::text AS today, ${HOTEL_ACTIVE} AS active
       FROM hotels h WHERE h.id = $1`,
    [hotelId],
  );
  if (!row) return null;
  return {
    status: statusOf(row),
    active: row.active,
    paidUntil: row.paid_until,
    daysLeft: row.days_left,
    graceDays: GRACE_DAYS,
    today: row.today,
  };
}
