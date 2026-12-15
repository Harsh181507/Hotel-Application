// Every minute: hotels whose service has ended (past paid_until + grace, or
// suspended) lose their open live connections. Requests are already refused
// on every call (lib/tokens.js); this also stops live updates to open screens.
import { query } from '../db/pool.js';
import { disconnectHotel } from '../lib/realtime.js';
import { HOTEL_ACTIVE, STAFF_BLOCKED } from '../lib/subscription.js';

const INTERVAL_MS = Number(process.env.SUBSCRIPTION_CHECK_MS || 60_000);

export async function disconnectEndedHotels() {
  const { rows } = await query(`SELECT h.id FROM hotels h WHERE NOT ${HOTEL_ACTIVE}`);
  for (const { id } of rows) disconnectHotel(id, STAFF_BLOCKED);
  return rows.length;
}

export function startSubscriptionJob() {
  const timer = setInterval(() => {
    disconnectEndedHotels().catch((err) => console.error('[subscriptions]', err.message));
  }, INTERVAL_MS);
  timer.unref();
  return timer;
}
