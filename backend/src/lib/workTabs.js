// The hotel's Google Sheet has one tab for each part of the hotel. This decides where a history line goes,
// from the words the app itself wrote ("Order #12 placed"), so lines that are only in the sheet can be sorted too.
import { AREAS } from './history.js';

export const WORK_TABS = ['Front desk', 'Kitchen', 'Housekeeping', 'Maintenance', 'Bookings', 'Payments', 'Admin'];

const BY_PART = {
  [AREAS.menu]: 'Kitchen', [AREAS.housekeeping]: 'Housekeeping',
  [AREAS.tables]: 'Bookings', [AREAS.vehicles]: 'Bookings', [AREAS.facilities]: 'Bookings',
};
const BY_ACTION = [ // things that happened in a guest's stay; the first that fits
  [/^(Order #\d+ |Food (order )?request)/, 'Kitchen'],
  [/^Maintenance request/, 'Maintenance'],
  [/^((Room cleaning|Housekeeping|Extra amenities|Amenities) request|Given to |Handed the job back$)/, 'Housekeeping'],
  [/^(Added to the bill|Removed from the bill|Discount given|Payment (received|confirmed|not received|removed)|Advance received|Guest says they paid)$/, 'Payments'],
  [/( booked| booking [a-z-]+)$/, 'Bookings'],
];
const DUTY = /^(On duty|On a break|Off duty)$/;
const BY_ROLE = { kitchen: 'Kitchen', maintenance: 'Maintenance', reception: 'Front desk' };

/** part: the "Part" column ("Guest", "Menu", "Team"...); role: the staff member who did it, when known. */
export function tabOf(part, action, role = '') {
  if (part === 'Guest') return BY_ACTION.find(([words]) => words.test(action))?.[1] ?? 'Front desk';
  if (part === AREAS.team && DUTY.test(action)) return BY_ROLE[role] ?? 'Admin';
  return BY_PART[part] ?? 'Admin';
}
