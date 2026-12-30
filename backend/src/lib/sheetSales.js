// Monthly sales, worked out from the rows of the hotel's own Google Sheet (columns: HISTORY_HEADER
// in jobs/historySheet.js), so they still work after old stays were deleted from the database.
export const CHANGED = 'Bill changed after check-out';

export const paise = (v) => Math.round((Number(v) || 0) * 100);
/** The app writes "2026-12-28 11:05". If somebody turned the cells into real dates, Google gives a day number. */
export const dayOf = (v) => (typeof v === 'number' ? new Date(Math.floor(v - 25569) * 864e5).toISOString().slice(0, 10)
  : /^\d{4}-\d{2}-\d{2}(?: |$)/.exec(String(v ?? '').trim())?.[0].trim() ?? null);

/** "Cash 200, UPI 300" is split; one way of paying has no amount, because "Paid" is all of it. */
function waysOf(by, paid) {
  const parts = by.split(', ').map((x) => /^(\D+?) (-?\d+(?:\.\d+)?)$/.exec(x));
  return parts.every(Boolean) ? parts.map(([, how, n]) => [how, paise(n)]) : [[by || 'Other', paid]];
}

/** Rows (A2:P) to stays. A second row of a stay holds only the difference; a first row that is there twice counts once. */
export function staysOf(rows) {
  const stays = new Map();
  for (const [i, r] of rows.entries()) {
    const day = dayOf(r[1]);
    const id = Number(r[5]);
    if (!day || !id) continue;
    const change = r[6] === CHANGED;
    const s = stays.get(id) ?? stays.set(id, { id, day, first: null, rows: 0, discount: 0, gst: 0, total: 0, paid: 0, ways: new Map(), refs: [] }).get(id);
    if (!change && s.first !== null) continue;
    if (!change) Object.assign(s, { first: i, day, by: String(r[13] ?? '') });
    s.rows++;
    if (r[15]) s.refs.push(String(r[15]));
    for (const [key, col] of [['discount', 8], ['gst', 9], ['total', 10], ['paid', 11]]) s[key] += paise(r[col]);
    if (paise(r[11]) || r[13]) for (const [how, n] of waysOf(String(r[13] ?? ''), paise(r[11]))) s.ways.set(how, (s.ways.get(how) ?? 0) + n);
  }
  return [...stays.values()];
}

/** The figures of some stays: one month, or a whole year. */
export function sum(stays) {
  const add = (key) => stays.reduce((n, s) => n + s[key], 0);
  const ways = new Map();
  for (const s of stays) for (const [how, n] of s.ways) if (n) ways.set(how, (ways.get(how) ?? 0) + n);
  return {
    stays: stays.length, bills: stays.filter((s) => s.total).length, sales: add('total'), paid: add('paid'), gst: add('gst'), discounts: -add('discount'),
    due: stays.reduce((n, s) => n + Math.max(0, s.total - s.paid), 0),
    methods: [...ways].map(([method, amount]) => ({ method, amount })).sort((a, b) => b.amount - a.amount),
  };
}

export function monthOf(stays, month) {
  const own = stays.filter((s) => s.day.startsWith(month));
  const [y, m] = month.split('-').map(Number);
  const days = Array.from({ length: new Date(Date.UTC(y, m, 0)).getUTCDate() }, (_, i) => ({ day: `${month}-${String(i + 1).padStart(2, '0')}`, amount: 0 }));
  for (const s of own) days[Number(s.day.slice(8)) - 1].amount += s.total;
  return { month, ...sum(own), days };
}

/** Newest month first. */
export const monthsOf = (stays) => [...new Set(stays.map((s) => s.day.slice(0, 7)))].sort().reverse()
  .map((month) => ({ month, ...sum(stays.filter((s) => s.day.startsWith(month))) }));
