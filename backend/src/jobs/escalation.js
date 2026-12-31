// Late work. Runs after a change, then sleeps until the next thing becomes late (lib/wake.js). Who is told, step by step:
//   1. at once:            the department the task belongs to (request:new, order:new)
//   2. after the limit:    the front desk and admin in red, and the people who should do it, again and again
//   3. after twice the limit: marked urgent, and an unfinished task goes to its whole department
// Housekeeping has a step in between: its manager is told after 3 minutes (lib/assign.js).
// Two limits per hotel: escalate_after_minutes (nobody accepted it) and finish_after_minutes
// (accepted but not done, or an order not delivered). The UPDATE ... RETURNING claims each
// alert exactly once, so this is safe with several server instances.
import { query } from '../db/pool.js';
import { emitTo } from '../lib/realtime.js';
import { MANUAL, onDuty } from '../lib/duty.js';
import { STEP_MINUTES, watchHousekeeping } from '../lib/assign.js';
import { lateReason } from '../lib/late.js';
import { HOTEL_ACTIVE } from '../lib/subscription.js';
import { startJob } from '../lib/wake.js';

// Set only by the tests, which change times directly in the database: check this often.
const TEST_MS = Number(process.env.ESCALATION_INTERVAL_MS || 0);

// "waiting" = nobody has started; "since" = when the wait began. The ping repeats every 5 minutes
// (15 for work in progress), or sooner if the hotel's limit is shorter. Things left for more than
// a day stay red on the screens but stop pinging.
const REQUESTS = ['requests', 'open', ['in_progress'], 'x.updated_at'];
const ORDERS = ['orders', 'placed', ['preparing', 'on_the_way'], 'x.created_at'];
const timesOf = (waiting, workingSince) => ({
  since: `(CASE WHEN x.status = '${waiting}' THEN x.updated_at ELSE ${workingSince} END)`,
  limit: `make_interval(mins => CASE WHEN x.status = '${waiting}' THEN h.escalate_after_minutes ELSE h.finish_after_minutes END)`,
  repeat: `make_interval(mins => CASE WHEN x.status = '${waiting}' THEN LEAST(h.escalate_after_minutes, 5) ELSE LEAST(h.finish_after_minutes, 15) END)`,
});
const claimLate = ([table, waiting, working, workingSince]) => {
  const { since, limit, repeat } = timesOf(waiting, workingSince);
  return `UPDATE ${table} x
      SET escalated_at = COALESCE(x.escalated_at, now()), alerted_at = now(),
          alert_level = CASE WHEN ${since} <= now() - 2 * ${limit} THEN 2 ELSE 1 END
     FROM hotels h, stays s, rooms r
    WHERE h.id = x.hotel_id AND s.id = x.stay_id AND r.id = s.room_id AND ${HOTEL_ACTIVE} AND s.active
      AND x.status IN ('${[waiting, ...working].join("','")}')
      AND ${since} <= now() - ${limit}
      AND (x.alerted_at IS NULL
           OR (${since} > now() - interval '24 hours'
               AND (x.alerted_at <= now() - ${repeat} OR (x.alert_level < 2 AND ${since} <= now() - 2 * ${limit}))))
   RETURNING x.*, ${since} AS since, r.number AS room_number, s.guest_name`;
};

export async function escalateLateWork() {
  const { rows: requests } = await query(`
    WITH late AS (${claimLate(REQUESTS)})
    SELECT late.*, a.name AS assigned_name, ${MANUAL} AS manual FROM late JOIN hotels h ON h.id = late.hotel_id LEFT JOIN staff a ON a.id = late.assigned_to`);
  for (const r of requests) {
    // Work somebody has accepted (or was given) is first only theirs, and the front desk's.
    const theirs = Boolean(r.assigned_to) && (r.status === 'in_progress' ? r.alert_level < 2 : r.department === 'housekeeping');
    const everybody = !theirs && !(r.department === 'housekeeping' && r.manual);
    const staffIds = r.assigned_to ? [r.assigned_to] : [];
    if (everybody && r.department === 'housekeeping') staffIds.push(...await onDuty(r.hotel_id)); // nobody who is off duty
    emitTo(r.hotel_id, {
      desk: true, managers: r.department === 'housekeeping', dept: everybody && r.department !== 'housekeeping' ? r.department : null, staffIds,
    }, 'request:escalated', { ...r, why: lateReason(r) });
  }

  const { rows: orders } = await query(claimLate(ORDERS));
  for (const o of orders) emitTo(o.hotel_id, { desk: true, dept: 'kitchen' }, 'order:escalated', { ...o, why: lateReason(o) });

  return { requests: requests.length, orders: orders.length };
}

// The next moment claimLate() has something to say about a row: late for the first time, urgent, or the next ping.
const nextLate = ([table, waiting, working, workingSince]) => {
  const { since, limit, repeat } = timesOf(waiting, workingSince);
  return `SELECT CASE WHEN x.alerted_at IS NULL THEN ${since} + ${limit}
                      ELSE LEAST(x.alerted_at + ${repeat}, CASE WHEN x.alert_level < 2 THEN ${since} + 2 * ${limit} END) END AS at,
                 CASE WHEN x.alerted_at IS NOT NULL THEN ${since} + interval '24 hours' END AS until
            FROM ${table} x JOIN hotels h ON h.id = x.hotel_id JOIN stays s ON s.id = x.stay_id
           WHERE ${HOTEL_ACTIVE} AND s.active AND x.status IN ('${[waiting, ...working].join("','")}')`;
};

/** Milliseconds until the next late order, request or housekeeping step, or null when nothing is waiting. */
export async function nextLateWork() {
  const step = `make_interval(mins => ${STEP_MINUTES})`;
  // Jobs that found no housekeeper on duty are tried again when something changes (somebody comes on duty).
  const { rows: [{ ms }] } = await query(`
    SELECT extract(epoch FROM min(at) - now()) * 1000 AS ms FROM (
      ${nextLate(REQUESTS)}
      UNION ALL ${nextLate(ORDERS)}
      UNION ALL SELECT x.step_at + ${step}, NULL FROM requests x JOIN hotels h ON h.id = x.hotel_id JOIN stays s ON s.id = x.stay_id
        WHERE ${HOTEL_ACTIVE} AND s.active AND x.department = 'housekeeping' AND x.status = 'open' AND x.hk_late_at IS NULL
          AND (x.assigned_to IS NOT NULL OR ${MANUAL})
      UNION ALL SELECT r.hk_updated_at + ${step}, NULL FROM rooms r JOIN hotels h ON h.id = r.hotel_id
        WHERE ${HOTEL_ACTIVE} AND ${MANUAL} AND r.hk_status = 'dirty' AND r.hk_priority AND NOT r.dnd AND r.hk_assigned_to IS NULL
          AND r.hk_updated_at + ${step} > now()
    ) due WHERE until IS NULL OR GREATEST(at, now()) < until`);
  return ms === null ? null : (Number(ms) > 0 ? Math.ceil(Number(ms)) + 200 : 0);
}

export const startEscalationJob = () => startJob('late work', async () => {
  const results = await Promise.allSettled([escalateLateWork(), watchHousekeeping()]);
  for (const r of results) if (r.status === 'rejected') console.error('[late work]', r.reason.message);
  return results.some((r) => r.status === 'rejected') ? 60_000 : nextLateWork();
}, { gapMs: TEST_MS || 15_000, maxMs: TEST_MS || 6 * 60 * 60_000 });
