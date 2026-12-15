import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { HttpError } from './errors.js';
import { GUEST_BLOCKED, HOTEL_ACTIVE, STAFF_BLOCKED } from './subscription.js';

export const signStaffToken = (staff) =>
  jwt.sign({ typ: 'staff', sid: staff.id, hid: staff.hotel_id, role: staff.role }, config.jwtSecret, { expiresIn: '12h' });

// The guest token carries the stay's token_version: changing the code or
// checking out bumps the version, which logs the old guest out everywhere.
export const signGuestToken = (stay) =>
  jwt.sign({ typ: 'guest', stay: stay.id, hid: stay.hotel_id, v: stay.token_version }, config.jwtSecret, { expiresIn: '30d' });

// Verifies a token and confirms the account is still valid in the database.
// Returns a "principal" object describing who is calling.
export async function authenticate(token) {
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    throw new HttpError(401, 'Invalid or expired session');
  }

  if (payload.typ === 'staff') {
    const { rows: [staff] } = await query(
      `SELECT s.id, s.hotel_id, s.name, s.role, ${HOTEL_ACTIVE} AS hotel_active
         FROM staff s JOIN hotels h ON h.id = s.hotel_id
        WHERE s.id = $1 AND s.active`,
      [payload.sid],
    );
    if (!staff) throw new HttpError(401, 'Account disabled');
    // Checked on every request, so a paused hotel is locked out at once,
    // including people who are already logged in.
    if (!staff.hotel_active) throw new HttpError(401, STAFF_BLOCKED);
    return { type: 'staff', id: staff.id, hotelId: staff.hotel_id, name: staff.name, role: staff.role };
  }

  if (payload.typ === 'guest') {
    const { rows: [stay] } = await query(
      `SELECT s.id, s.hotel_id, s.guest_name, s.token_version, s.room_id, r.number AS room_number,
              ${HOTEL_ACTIVE} AS hotel_active
         FROM stays s JOIN rooms r ON r.id = s.room_id JOIN hotels h ON h.id = s.hotel_id
        WHERE s.id = $1 AND s.active`,
      [payload.stay],
    );
    if (!stay || stay.token_version !== payload.v) throw new HttpError(401, 'Your session has ended');
    if (!stay.hotel_active) throw new HttpError(401, GUEST_BLOCKED);
    return {
      type: 'guest', id: stay.id, stayId: stay.id, hotelId: stay.hotel_id, name: stay.guest_name,
      roomId: stay.room_id, roomNumber: stay.room_number,
    };
  }

  throw new HttpError(401, 'Invalid session');
}
