// Late work, checked every 15 seconds. Who is told, step by step:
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
import { watchHousekeeping } from '../lib/assign.js';
import { lateReason } from '../lib/late.js';
import { HOTEL_ACTIVE } from '../lib/subscription.js';

const INTERVAL_MS = Number(process.env.ESCALATION_INTERVAL_MS || 15_000);

// "waiting" = nobody has started; "since" = when the wait began. The ping repeats every 5 minutes
// (15 for work in progress), or sooner if the hotel's limit is shorter. Things left for more than
// a day stay red on the screens but stop pinging.
const claimLate = (table, waiting, working, workingSince) => {
  const since = `(CASE WHEN x.status = '${waiting}' THEN x.updated_at ELSE ${workingSince} END)`;
  const limit = `make_interval(mins => CASE WHEN x.status = '${waiting}' THEN h.escalate_after_minutes ELSE h.finish_after_minutes END)`;
  const repeat = `make_interval(mins => CASE WHEN x.status = '${waiting}' THEN LEAST(h.escalate_after_minutes, 5) ELSE LEAST(h.finish_after_minutes, 15) END)`;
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
    WITH late AS (${claimLate('requests', 'open', ['in_progress'], 'x.updated_at')})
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

  const { rows: orders } = await query(claimLate('orders', 'placed', ['preparing', 'on_the_way'], 'x.created_at'));
  for (const o of orders) emitTo(o.hotel_id, { desk: true, dept: 'kitchen' }, 'order:escalated', { ...o, why: lateReason(o) });

  return { requests: requests.length, orders: orders.length };
}

export function startEscalationJob() {
  const timer = setInterval(() => {
    escalateLateWork().catch((err) => console.error('[escalation]', err.message));
    watchHousekeeping().catch((err) => console.error('[housekeeping]', err.message));
  }, INTERVAL_MS);
  timer.unref();
  return timer;
}
