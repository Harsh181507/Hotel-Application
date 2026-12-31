// How many requests each hotel sends to this server, by month (India time). Only for Signmozo's
// own calculations: nothing is limited by it. Counted in memory and added to the database at most
// once in 5 minutes, and only when there were requests, so counting costs almost nothing.
import { query } from '../db/pool.js';

const SAVE_AFTER = 5 * 60_000;
const SAME_PHONE = 10 * 60_000;
const MAX_PHONES = 5000;
const monthNow = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
const monthBefore = (month) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
};

let waiting = new Map(); // "hotel month" -> requests not saved yet
let timer = null;
let saving = Promise.resolve();

export function countRequest(hotelId, n = 1) {
  const key = `${hotelId} ${monthNow()}`;
  waiting.set(key, (waiting.get(key) ?? 0) + n);
  later();
}

function later() {
  timer ??= setTimeout(() => saveCounts().catch((err) => console.error('Could not save the request counts:', err.message)), SAVE_AFTER).unref();
}

export function saveCounts() {
  clearTimeout(timer);
  timer = null;
  saving = saving.catch(() => {}).then(async () => {
    if (!waiting.size) return;
    const batch = waiting;
    waiting = new Map();
    const rows = [...batch].map(([key, n]) => [...key.split(' '), n]);
    try {
      await query(
        `INSERT INTO request_counts (hotel_id, month, requests)
         SELECT x.hotel_id, x.month, x.n FROM unnest($1::int[], $2::text[], $3::bigint[]) AS x(hotel_id, month, n)
           JOIN hotels h ON h.id = x.hotel_id
         ON CONFLICT (hotel_id, month) DO UPDATE SET requests = request_counts.requests + excluded.requests`,
        [rows.map((r) => Number(r[0])), rows.map((r) => r[1]), rows.map((r) => r[2])],
      );
    } catch (err) { // keep what was not saved, and try again later
      for (const [key, n] of batch) waiting.set(key, (waiting.get(key) ?? 0) + n);
      later();
      throw err;
    }
  });
  return saving;
}

/** For the owner page: a function that gives this month and the last one of a hotel. */
export async function readCounts() {
  await saveCounts().catch((err) => console.error('Could not save the request counts:', err.message));
  const now = monthNow();
  const last = monthBefore(now);
  const { rows } = await query('SELECT hotel_id, month, requests FROM request_counts WHERE month IN ($1, $2)', [now, last]);
  const of = (id, month) => ({ month, requests: Number(rows.find((r) => r.hotel_id === id && r.month === month)?.requests ?? 0) });
  return (id) => ({ now: of(id, now), last: of(id, last) });
}

// Pages and their files say nothing about the hotel. They wait here until the same phone or
// computer sends its next request that does: that is a moment later, when the page has opened.
const unknown = new Map(); // address -> { n, at }

/** Express: counts every request, except the hosting's own checks and Signmozo's owner page. */
export function countRequests(req, res, next) {
  const path = req.path;
  if (path === '/health' || path.startsWith('/api/owner')) return next();
  const phone = req.get('x-forwarded-for')?.split(',')[0].trim() || req.ip;
  res.on('close', () => {
    const hotelId = req.user?.hotelId ?? res.locals.hotelId;
    const kept = unknown.get(phone);
    const before = kept && Date.now() - kept.at < SAME_PHONE ? kept.n : 0;
    unknown.delete(phone);
    if (hotelId) return countRequest(hotelId, before + 1);
    unknown.set(phone, { n: before + 1, at: Date.now() });
    if (unknown.size > MAX_PHONES) unknown.delete(unknown.keys().next().value);
  });
  next();
}
