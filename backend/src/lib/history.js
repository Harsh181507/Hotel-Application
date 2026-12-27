// History: who did what, and when. Lines about a guest belong to their stay, so a stay is one
// row in the list however much happened in it. Everything else (menu, team, settings...) is
// one row a day per area. Lines are only ever added: the app has no way to change them.
import { query } from '../db/pool.js';
import { BILL_TOTALS } from './billing-sql.js';
import { notFound } from './errors.js';

export const AREAS = {
  menu: 'Menu', team: 'Team', settings: 'Settings', answers: 'Answers', rooms: 'Rooms', housekeeping: 'Room cleaning',
  tables: 'Restaurant tables', vehicles: 'Vehicles', facilities: 'Pool, gym and spa',
};
const PAGE = 40;

/** Adds a line. Pass `db` (a transaction client) when it's part of a bigger change. */
export async function record({ db = { query }, hotelId, stayId = null, area = 'stay', staffId = null, byGuest = false, action, detail = '' }) {
  await db.query(
    'INSERT INTO activity_log (hotel_id, stay_id, area, staff_id, by_guest, action, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [hotelId, stayId, area, staffId, byGuest, action, detail.slice(0, 500)],
  );
}

/** For routes: records something this staff member did outside a guest's stay. */
export const recordWork = (req, area, action, detail = '') => record({ hotelId: req.user.hotelId, staffId: req.user.id, area, action, detail });

// "stay-12", or "menu-2026-10-14" (the hotel's own date).
const KEY = `CASE WHEN a.stay_id IS NOT NULL THEN 'stay-' || a.stay_id
  ELSE a.area || '-' || to_char(a.created_at AT TIME ZONE h.timezone, 'YYYY-MM-DD') END`;
const FROM = 'FROM activity_log a JOIN hotels h ON h.id = a.hotel_id LEFT JOIN staff st ON st.id = a.staff_id WHERE a.hotel_id = $1';

const staysOf = async (hotelId, ids) => new Map((await query(
  `SELECT s.id, s.guest_name, s.active, s.checked_in_at, s.checked_out_at, r.number AS room_number, t.total, t.paid,
          (SELECT left(string_agg(c.description, '; ' ORDER BY c.id), 200) FROM charges c WHERE c.stay_id = s.id AND c.voided_at IS NULL) AS items
     FROM stays s JOIN rooms r ON r.id = s.room_id ${BILL_TOTALS}
    WHERE s.hotel_id = $1 AND s.id = ANY($2)`,
  [hotelId, ids],
)).rows.map((s) => [s.id, {
  id: s.id, roomNumber: s.room_number, guestName: s.guest_name, active: s.active, checkedInAt: s.checked_in_at, checkedOutAt: s.checked_out_at,
  items: s.items ?? '', totalPaise: s.total, balancePaise: s.total - s.paid,
}]));

/** The newest rows, or those older than `before` (the `last` of the last row shown). */
export async function listHistory(hotelId, before = null) {
  const { rows: found } = await query(
    `SELECT ${KEY} AS key, a.stay_id, a.area, max(a.id)::int AS last, max(a.created_at) AS at, count(*)::int AS lines
       ${FROM} GROUP BY 1, 2, 3 HAVING $2::bigint IS NULL OR max(a.id) < $2 ORDER BY last DESC LIMIT ${PAGE + 1}`,
    [hotelId, before],
  );
  const groups = found.slice(0, PAGE);
  const [stays, { rows: parts }] = await Promise.all([
    staysOf(hotelId, groups.filter((g) => g.stay_id).map((g) => g.stay_id)),
    query(
      `SELECT ${KEY} AS key, a.action, st.name, count(*)::int AS n ${FROM} AND ${KEY} = ANY($2) GROUP BY 1, 2, 3 ORDER BY min(a.id)`,
      [hotelId, groups.map((g) => g.key)],
    ),
  ]);
  return {
    more: found.length > PAGE,
    groups: groups.map((g) => {
      const own = parts.filter((p) => p.key === g.key);
      const actions = new Map();
      for (const p of own) actions.set(p.action, (actions.get(p.action) ?? 0) + p.n);
      return {
        key: g.key, last: g.last, at: g.at, lines: g.lines, area: g.area, title: AREAS[g.area] ?? 'Guest',
        people: [...new Set(own.map((p) => p.name).filter(Boolean))],
        summary: g.stay_id ? '' : [...actions].map(([action, n]) => (n > 1 ? `${action} (${n})` : action)).join(', '),
        stay: stays.get(g.stay_id) ?? null,
      };
    }),
  };
}

/** Everything that happened in one row of the list, oldest first. */
export async function historyLines(hotelId, key) {
  const [, area, rest] = /^([a-z]+)-(.+)$/.exec(key);
  const { rows } = await query(
    `SELECT a.id::int AS id, a.created_at AS at, a.action, a.detail, st.name AS staff, a.by_guest ${FROM}
        AND ${area === 'stay' ? 'a.stay_id = $2::int' : `a.stay_id IS NULL AND a.area = $3 AND ${KEY} = $2`}
      ORDER BY a.created_at, a.id LIMIT 2000`,
    area === 'stay' ? [hotelId, Number(rest)] : [hotelId, key, area],
  );
  if (!rows.length) throw notFound('History not found');
  return rows.map((l) => ({ id: l.id, at: l.at, action: l.action, detail: l.detail, who: l.staff ?? (l.by_guest ? 'Guest' : '') }));
}
