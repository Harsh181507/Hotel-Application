// The list behind the red bar on the staff screens: everything that is late right now.
import { query } from '../db/pool.js';
import { DEPARTMENT_LABELS, departmentOf, HK_MANAGER } from './departments.js';
import { MANUAL } from './duty.js';
import { HOUSEKEEPER_SEES } from './requests.js';
import { REQUEST_LABELS } from './requestTypes.js';

const capital = (s) => s[0].toUpperCase() + s.slice(1);

/** Who should have done what, in one sentence. Works for a request and for a room service order. */
export function lateReason(item, readerId = null) {
  if (item.status === 'open' && item.department === 'housekeeping') {
    if (item.assigned_to) return `${item.assigned_to === readerId ? 'You have' : `${item.assigned_name ?? 'The housekeeper'} has`} not accepted it`;
    if (item.manual) return 'No housekeeper has been chosen';
  }
  if (item.status === 'open') return `${capital(DEPARTMENT_LABELS[item.department])} has not accepted it`;
  if (item.status === 'in_progress') {
    const who = item.assigned_to && item.assigned_to === readerId ? 'You' : item.assigned_name ?? 'Someone';
    return `${who} accepted it, but it is not done`;
  }
  return { placed: 'The kitchen has not accepted it', preparing: 'Still being prepared', on_the_way: 'Not delivered yet' }[item.status] ?? 'Late';
}

/** The front desk sees everything; a department sees its own work, and a colleague's only once it is urgent. */
export async function listLate(user) {
  const dept = departmentOf(user);
  const { rows: requests } = await query(
    `SELECT q.id, q.type, q.department, q.details, q.status, q.assigned_to, a.name AS assigned_name, q.alert_level, q.alerted_at,
            q.updated_at AS since, ${MANUAL} AS manual, r.number AS room_number
       FROM requests q JOIN stays s ON s.id = q.stay_id JOIN rooms r ON r.id = s.room_id JOIN hotels h ON h.id = q.hotel_id LEFT JOIN staff a ON a.id = q.assigned_to
      WHERE q.hotel_id = $1 AND s.active AND (q.escalated_at IS NOT NULL OR ($4 AND q.hk_late_at IS NOT NULL)) AND q.status IN ('open', 'in_progress')
        AND ($2::text IS NULL OR (q.department = $2 AND ($4 OR q.status = 'open' OR q.assigned_to IS NULL OR q.assigned_to = $3 OR q.alert_level = 2)))
        AND (NOT $5 OR ${HOUSEKEEPER_SEES('$3::int')})`,
    [user.hotelId, dept, user.id, user.role === HK_MANAGER, user.role === 'housekeeping'],
  );
  const { rows: orders } = dept && dept !== 'kitchen' ? { rows: [] } : await query(
    `SELECT o.id, o.status, o.alert_level, o.alerted_at, o.created_at AS since, r.number AS room_number
       FROM orders o JOIN stays s ON s.id = o.stay_id JOIN rooms r ON r.id = s.room_id
      WHERE o.hotel_id = $1 AND s.active AND o.escalated_at IS NOT NULL AND o.status IN ('placed', 'preparing', 'on_the_way')`,
    [user.hotelId],
  );
  const row = (kind, text) => (x) => ({
    key: `${kind}-${x.id}`, page: kind === 'order' ? 'orders' : 'tasks', id: x.id, room: x.room_number, text: text(x), why: lateReason(x, user.id),
    waiting: x.status === 'open' || x.status === 'placed', since: x.since, urgent: x.alert_level === 2, alerted_at: x.alerted_at,
  });
  return [
    ...requests.map(row('request', (q) => (q.details ? `${REQUEST_LABELS[q.type]}: ${q.details}` : REQUEST_LABELS[q.type]))),
    ...orders.map(row('order', (o) => `Room service order #${o.id}`)),
  ].sort((a, b) => b.urgent - a.urgent || a.since - b.since);
}
