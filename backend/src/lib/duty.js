// Who works in housekeeping right now, and how the jobs are given out.
//   auto:   a request rings every housekeeper on duty, and the first to accept takes it
//   manual: it rings the housekeeping manager, who gives it to one person (lib/assign.js)
import { query } from '../db/pool.js';

// Manual needs somebody to do it: without an active manager login the hotel works in auto. (h = hotels)
export const MANUAL = `(h.hk_mode = 'manual' AND EXISTS (SELECT 1 FROM staff m WHERE m.hotel_id = h.id AND m.role = 'hk_manager' AND m.active))`;

export const firstName = (name) => name.trim().split(/\s+/)[0];

export async function housekeepingSetup(hotelId) {
  const { rows: [h] } = await query(
    `SELECT h.hk_mode AS mode, ${MANUAL} AS manual, h.hk_show_name AS "showName", h.require_inspection AS "requireInspection",
            EXISTS (SELECT 1 FROM staff m WHERE m.hotel_id = h.id AND m.role = 'hk_manager' AND m.active) AS "hasManager"
       FROM hotels h WHERE h.id = $1`,
    [hotelId],
  );
  return h;
}

/** What a housekeeping screen needs: Auto or Manual, and whether this person is on duty. */
export async function hkSetupFor(user) {
  const { mode, manual, hasManager } = await housekeepingSetup(user.hotelId);
  const { rows: [me] } = await query('SELECT duty FROM staff WHERE id = $1', [user.id]);
  return { mode, manual, hasManager, duty: me.duty };
}

export async function onDuty(hotelId) {
  const { rows } = await query("SELECT id FROM staff WHERE hotel_id = $1 AND role = 'housekeeping' AND active AND duty = 'on'", [hotelId]);
  return rows.map((r) => r.id);
}

/** Every housekeeper with their jobs, best choice for this floor first: free, looks after the floor, fewest jobs. */
export async function listHousekeepers(hotelId, { floor = '', exclude = [], floorFirst = false } = {}) {
  const { rows } = await query(
    `SELECT st.id, st.name, st.floors, st.duty,
            (SELECT count(*) FROM rooms x WHERE x.hk_assigned_to = st.id AND x.hk_status IN ('dirty', 'cleaning'))::int AS open_rooms,
            (SELECT count(*) FROM requests q JOIN stays s ON s.id = q.stay_id
              WHERE q.assigned_to = st.id AND q.status IN ('open', 'in_progress') AND q.type <> 'housekeeping' AND s.active)::int AS open_requests
       FROM staff st WHERE st.hotel_id = $1 AND st.role = 'housekeeping' AND st.active ORDER BY st.name, st.id`,
    [hotelId],
  );
  const people = rows.map((p) => ({
    ...p, jobs: p.open_rooms + p.open_requests,
    on_floor: Boolean(floor) && p.floors.split(',').map((f) => f.trim()).includes(floor),
    can_take: p.duty === 'on' && !exclude.includes(p.id),
  }));
  const free = (p) => (floorFirst ? 0 : Number(p.jobs > 0));
  people.sort((a, b) => b.can_take - a.can_take || free(a) - free(b) || b.on_floor - a.on_floor || a.jobs - b.jobs || a.id - b.id);
  return people.map((p, i) => ({ ...p, suggested: i === 0 && p.can_take }));
}

/** The best housekeeper on duty for a floor, or null. */
export async function pickHousekeeper(hotelId, floor, options = {}) {
  const [best] = await listHousekeepers(hotelId, { ...options, floor });
  return best?.can_take ? best.id : null;
}
