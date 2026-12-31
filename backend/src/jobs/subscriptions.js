// Hotels whose service has ended (past paid_until + grace, or suspended) lose their open live
// connections. Requests are already refused on every call (lib/tokens.js); this also stops live
// updates to open screens. Runs when Signmozo changes a hotel, and at the midnight a hotel's time ends.
import { query } from '../db/pool.js';
import { disconnectHotel } from '../lib/realtime.js';
import { GRACE_DAYS, HOTEL_ACTIVE, STAFF_BLOCKED } from '../lib/subscription.js';
import { startJob } from '../lib/wake.js';

const TEST_MS = Number(process.env.SUBSCRIPTION_CHECK_MS || 0);

export async function disconnectEndedHotels() {
  const { rows } = await query(`SELECT h.id FROM hotels h WHERE NOT ${HOTEL_ACTIVE}`);
  for (const { id } of rows) disconnectHotel(id, STAFF_BLOCKED);
  return rows.length;
}

/** Milliseconds until the next hotel's service ends, or null. */
export async function nextEnd() {
  const { rows: [{ ms }] } = await query(
    `SELECT extract(epoch FROM min((h.paid_until + ${GRACE_DAYS + 1})::timestamp AT TIME ZONE h.timezone) - now()) * 1000 AS ms
       FROM hotels h WHERE h.paid_until IS NOT NULL AND ${HOTEL_ACTIVE}`,
  );
  return ms === null ? null : (Number(ms) > 0 ? Math.ceil(Number(ms)) + 500 : 0);
}

export const startSubscriptionJob = () => startJob('subscriptions', async () => {
  await disconnectEndedHotels();
  return nextEnd();
}, { on: 'owner', gapMs: TEST_MS || 2_000, maxMs: TEST_MS || 6 * 60 * 60_000 });
