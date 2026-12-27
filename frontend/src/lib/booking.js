// Dates and times for bookings. They are always in the hotel's time zone: the server
// sends hotel-local text like "2026-10-14" and "2026-10-14 19:30", so nothing here
// depends on the time zone of the phone or computer.

import { Dumbbell, Flower2, Waves } from 'lucide-react';

export const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const dayFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const shortDayFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric' });

/** "Today", "Tomorrow", "Thu 16" */
export function dayChip(date, today) {
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  return shortDayFmt.format(new Date(`${date}T00:00:00Z`));
}

/** "Thu, 16 Oct" */
export const dayLong = (date) => dayFmt.format(new Date(`${date}T00:00:00Z`));

/** "19:30" -> "7:30 pm" */
export function time12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** Minutes since 1970 for a hotel-local "YYYY-MM-DD HH:MM" (only for comparing). */
export const localMinutes = (local) => Date.parse(`${local.replace(' ', 'T')}:00Z`) / 60_000;

/** "2026-10-14 19:30" + 90 min -> "2026-10-14 21:00" */
export function addMinutesLocal(local, minutes) {
  return new Date((localMinutes(local) + minutes) * 60_000).toISOString().slice(0, 16).replace('T', ' ');
}

/** "7:30 pm" if on `date`, else "Thu, 16 Oct 7:30 pm". */
export function localLabel(local, date = null) {
  const [d, t] = local.split(' ');
  return d === date ? time12(t) : `${dayLong(d)} ${time12(t)}`;
}

/** "10:00 am – 1:00 pm" (with dates when the range crosses days or isn't on `date`). */
export function rangeLabel(startLocal, endLocal, date = null) {
  const sameDay = startLocal.slice(0, 10) === endLocal.slice(0, 10);
  const day = startLocal.slice(0, 10);
  return `${localLabel(startLocal, date)} – ${sameDay ? localLabel(endLocal, day) : localLabel(endLocal, null)}`;
}

/** Every half hour of the day: ["00:00", "00:30", ... "23:30"] */
export const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

export const VEHICLE_DURATIONS = [
  { hours: 1, label: '1 hour' }, { hours: 2, label: '2 hours' }, { hours: 3, label: '3 hours' }, { hours: 4, label: '4 hours' },
  { hours: 6, label: '6 hours' }, { hours: 8, label: '8 hours' }, { hours: 12, label: '12 hours' },
  { hours: 24, label: '1 day' }, { hours: 48, label: '2 days' }, { hours: 72, label: '3 days' },
];

export const PRICE_UNIT = { hour: 'per hour', day: 'per day', trip: 'per trip' };

/** Same rule as the server: hourly, per started day, or one price per trip. */
export function vehiclePrice(vehicle, hours) {
  if (vehicle.priceUnit === 'hour') return vehicle.pricePaise * hours;
  if (vehicle.priceUnit === 'day') return vehicle.pricePaise * Math.ceil(hours / 24);
  return vehicle.pricePaise;
}

export const TABLE_STATUS = {
  confirmed: { label: 'Confirmed', tone: 'green' },
  seated: { label: 'Seated', tone: 'blue' },
  completed: { label: 'Completed', tone: 'grey' },
  cancelled: { label: 'Cancelled', tone: 'grey' },
  no_show: { label: 'No-show', tone: 'red' },
};

export const VEHICLE_STATUS = {
  confirmed: { label: 'Confirmed', tone: 'green' },
  completed: { label: 'Completed', tone: 'grey' },
  cancelled: { label: 'Cancelled', tone: 'grey' },
};

/** What guests can book by the slot. */
export const FACILITY_KIND = {
  pool: { label: 'Pool', Icon: Waves },
  gym: { label: 'Gym', Icon: Dumbbell },
  spa: { label: 'Spa', Icon: Flower2 },
};

export const FACILITY_STATUS = {
  confirmed: { label: 'Confirmed', tone: 'green' },
  arrived: { label: 'Arrived', tone: 'blue' },
  completed: { label: 'Completed', tone: 'grey' },
  cancelled: { label: 'Cancelled', tone: 'grey' },
  no_show: { label: 'No-show', tone: 'red' },
};

/** 60 -> "1 hour slots", 90 -> "90 min slots" */
export const slotLabel = (minutes) => (minutes % 60 ? `${minutes} min slots` : `${minutes / 60} hour slots`);

export const PAY_STATUS = {
  paid: { label: 'Paid', tone: 'green' },
  pending: { label: 'Checking', tone: 'amber' },
  unpaid: { label: 'Unpaid', tone: 'red' },
};

export const CHARGE_KIND = {
  room_service: 'Room service',
  restaurant: 'Restaurant',
  vehicle: 'Vehicle',
  facility: 'Pool, gym & spa',
  extra: 'Extra',
  discount: 'Discount',
};

export const PAYMENT_METHOD = { upi: 'UPI', cash: 'Cash', card: 'Card', advance: 'Advance', other: 'Other' };

/** upi://pay link: opens the guest's UPI app with the amount filled in. Also what the QR holds. */
export const upiLink = ({ upiId, payeeName }, amountPaise, note) =>
  `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(payeeName)}&am=${(amountPaise / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;

/**
 * The note on a UPI payment, so both sides can see what it was for: "Room 101 - 2 Tea, 1 Dosa +2 more".
 * UPI allows about 50 plain letters; the place always comes first, then as many items as fit.
 */
export function payNote(place, items = []) {
  const clean = (t) => String(t ?? '').replace(/[–−]/g, '-').replace(/[^A-Za-z0-9 .,:-]/g, ' ').replace(/\s+/g, ' ').trim();
  const names = items.map(clean).filter((t) => /[A-Za-z]/.test(t)), start = clean(place).slice(0, 30).trim();
  for (let n = names.length; n > 0; n--) {
    const note = `${start} - ${names.slice(0, n).join(', ')}${n < names.length ? ` +${names.length - n} more` : ''}`;
    if (note.length <= 50) return note;
  }
  return names.length ? `${start} - ${names[0]}`.slice(0, 50).trim() : start;
}

/** Payment note for these bill items. Room service shows its dishes, e.g. "2 Tea". */
export const roomNote = (roomNumber, items) => payNote(`Room ${roomNumber}`, items.filter((i) => i.kind !== 'discount')
  .flatMap((i) => (i.kind === 'room_service' ? i.description.replace(/^[^:]*:\s*/, '').split(', ') : [i.description])));
