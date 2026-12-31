// Small wrapper around Socket.IO so routes can push live updates.
// Socket.IO "rooms" used:
//   stay:<id>               -> the guest's devices for one stay
//   hotel:<id>:staff        -> front-desk screens (admin/reception) of a hotel
//   hotel:<id>:dept:<name>  -> department screens (housekeeping/kitchen/maintenance)
//   hotel:<id>:dept:hk_manager -> housekeeping managers (they are in dept:housekeeping as well)
//   hotel:<id>:member:<id>  -> one staff member's own devices
//   hotel:<id>:all          -> every screen of a hotel (to cut a paused hotel off)
import { HK_MANAGER } from './departments.js';
import { changed } from './wake.js';

let io = null;

export const setIo = (server) => { io = server; };

export const stayChannel = (stayId) => `stay:${stayId}`;
export const staffChannel = (hotelId) => `hotel:${hotelId}:staff`;
export const deptChannel = (hotelId, dept) => `hotel:${hotelId}:dept:${dept}`;
export const memberChannel = (hotelId, staffId) => `hotel:${hotelId}:member:${staffId}`;
export const hotelChannel = (hotelId) => `hotel:${hotelId}:all`;

// Sends an event to both the guest and the hotel's front desk.
export function emitToConversation(hotelId, stayId, event, data) {
  changed();
  io?.to(stayChannel(stayId)).to(staffChannel(hotelId)).emit(event, data);
}

export function emitToStaff(hotelId, event, data) {
  changed();
  io?.to(staffChannel(hotelId)).emit(event, data);
}

// Front desk + one department (+ optionally the guest). Socket.IO sends each
// connected screen the event once even if it is in several of these rooms.
export function emitOps(hotelId, dept, event, data, stayId = null) {
  changed();
  if (!io) return;
  let target = io.to(staffChannel(hotelId));
  if (dept && dept !== 'reception') target = target.to(deptChannel(hotelId, dept));
  if (stayId) target = target.to(stayChannel(stayId));
  target.emit(event, data);
}

// Exactly these people: the front desk, the housekeeping managers, a department, and/or some staff members.
export function emitTo(hotelId, { desk = false, managers = false, dept = null, staffIds = [] }, event, data) {
  changed();
  const channels = [
    desk && staffChannel(hotelId),
    managers && deptChannel(hotelId, HK_MANAGER),
    dept && dept !== 'reception' && deptChannel(hotelId, dept),
    ...staffIds.map((staffId) => memberChannel(hotelId, staffId)),
  ].filter(Boolean);
  if (io && channels.length) io.to(channels).emit(event, data);
}

export function emitToStay(stayId, event, data) {
  io?.to(stayChannel(stayId)).emit(event, data);
}

// Kicks the guest's open connections (after checkout or a code change).
export function endGuestSessions(stayId, reason, extra = {}) {
  if (!io) return;
  io.to(stayChannel(stayId)).emit('session:ended', { reason, ...extra });
  io.in(stayChannel(stayId)).disconnectSockets(true);
}

// Logs one staff member out on every open screen (login switched off, new password, new job).
export function endStaffSessions(hotelId, staffId, message) {
  if (!io) return;
  io.to(memberChannel(hotelId, staffId)).emit('service:paused', { message });
  io.in(memberChannel(hotelId, staffId)).disconnectSockets(true);
}

// Closes every open connection of a hotel whose service was paused. Their
// screens then try to reconnect, are refused and show the "paused" message.
export function disconnectHotel(hotelId, message) {
  if (!io) return;
  io.to(hotelChannel(hotelId)).emit('service:paused', { message });
  io.in(hotelChannel(hotelId)).disconnectSockets(true);
}
