// History and the hotel's own Google Sheet (admin): /api/staff/history/...
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireRoles, requireStaff, userLimiter } from '../middleware/auth.js';
import { AREAS, historyLines, listHistory, recordWork } from '../lib/history.js';
import { appendTo, backupSheetId, googleReady, isPublicSheet, readSheet, serviceAccountEmail } from '../lib/googleSheets.js';
import { HISTORY_HEADER, historySheetState, saveHotelHistory, setHistorySheet } from '../jobs/historySheet.js';
import { KEEP, keepState, setKeep } from '../jobs/cleanup.js';
import { dayOf, monthOf, monthsOf, staysOf, sum } from '../lib/sheetSales.js';
import { xlsx } from '../lib/xlsx.js';
import { HttpError } from '../lib/errors.js';
import { query } from '../db/pool.js';

const router = Router();
router.use(requireStaff, userLimiter, requireRoles('admin'));

// GET /api/staff/history?before=<last>  -> one row for each guest stay, one row a day for other work
router.get('/', async (req, res) => {
  const { before } = z.object({ before: z.coerce.number().int().positive().optional() }).parse(req.query);
  res.json(await listHistory(req.user.hotelId, before));
});

// ---------- The hotel's Google Sheet ----------

const state = async (req) => ({ ready: googleReady, email: serviceAccountEmail, ...await historySheetState(req.user.hotelId) });

// GET /api/staff/history/sheet
router.get('/sheet', async (req, res) => res.json(await state(req)));

// PUT /api/staff/history/sheet  { link }   ('' = stop saving)
const sheetLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 20, keyGenerator: (req) => `sheet:${req.user.hotelId}`, standardHeaders: 'draft-7', legacyHeaders: false });
const IN_USE = 'This sheet is already used for something else. Please make a new sheet for this hotel.';
router.put('/sheet', sheetLimiter, async (req, res) => {
  const { link } = z.object({ link: z.string().trim().max(300) }).parse(req.body);
  const { hotelId } = req.user;
  let sheet = '';
  if (link) {
    if (!googleReady) throw new HttpError(409, 'Google Sheets is not set up yet. Please contact Signmozo.');
    sheet = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,100})/.exec(link)?.[1];
    if (!sheet) throw new HttpError(400, 'Please paste the full link of a Google Sheet.');
    const { rowCount: taken } = await query('SELECT 1 FROM hotels WHERE history_sheet_id = $1 AND id <> $2', [sheet, hotelId]);
    if (taken || sheet === backupSheetId) throw new HttpError(409, IN_USE);
    const open = await isPublicSheet(sheet).catch(() => { throw new HttpError(502, 'Google is not answering. Please try again.'); });
    if (open) {
      throw new HttpError(409, 'Anyone with the link can open this sheet, and it will hold guests\' names and phone numbers. In the sheet press Share, change "Anyone with the link" to "Restricted", then try again.');
    }
    // Proves that the app can write there before anything is switched over.
    await appendTo(sheet, HISTORY_HEADER, []).catch((err) => { throw new HttpError(409, err.message); });
  }
  const before = await historySheetState(hotelId);
  try {
    await setHistorySheet(hotelId, sheet);
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, IN_USE); // another hotel's sheet
    throw err;
  }
  // A long history goes on being saved after this answer.
  if (sheet) await Promise.race([saveHotelHistory(hotelId), new Promise((done) => { setTimeout(done, 4000).unref(); })]);
  const now = await state(req);
  if (now.link !== before.link) await recordWork(req, 'settings', sheet ? 'Google Sheet connected' : 'Google Sheet disconnected');
  res.json(now);
});

// ---------- Old records ----------

// GET /api/staff/history/keep  -> { keep, sheet, old: { '1': 12 }, last }
router.get('/keep', async (req, res) => res.json(await keepState(req.user.hotelId)));

// PUT /api/staff/history/keep  { keep: '' | 7d | 1 | 3 | 6 }
router.put('/keep', sheetLimiter, async (req, res) => {
  const { keep } = z.object({ keep: z.enum(Object.keys(KEEP)) }).parse(req.body);
  const { hotelId } = req.user;
  const before = await keepState(hotelId);
  if (keep !== before.keep) await recordWork(req, 'settings', 'Old records', keep ? `Deleted after ${KEEP[keep]}` : 'Never deleted');
  await setKeep(hotelId, keep);
  res.json(await keepState(hotelId));
});

// ---------- Monthly sales, read from the Google Sheet and not from the database ----------

const salesLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 60, keyGenerator: (req) => `sales:${req.user.hotelId}`, standardHeaders: 'draft-7', legacyHeaders: false });
async function salesRows(req) {
  const { rows: [h] } = await query('SELECT name, history_sheet_id AS sheet FROM hotels WHERE id = $1', [req.user.hotelId]);
  if (!googleReady || !h.sheet) return null;
  const [[head = []], rows] = await readSheet(h.sheet, ['A1:O1', 'A2:P']).catch((err) => { throw new HttpError(502, err.message); });
  if (head.length && HISTORY_HEADER.slice(0, 15).some((x, i) => String(head[i] ?? '').trim() !== x)) {
    throw new HttpError(409, `The columns of the Google Sheet were changed. Put the headings in the first row back as they were: ${HISTORY_HEADER.join(', ')}.`);
  }
  return { name: h.name, rows, stays: staysOf(rows) };
}

// GET /api/staff/history/sales  -> every month, newest first, each with its days
router.get('/sales', salesLimiter, async (req, res) => {
  const all = await salesRows(req);
  res.json({ connected: Boolean(all), months: all ? monthsOf(all.stays).map((m) => monthOf(all.stays, m.month)) : [] });
});

// GET /api/staff/history/sales/2026-12.xlsx, or /2026.xlsx for April 2026 to March 2027
router.get('/sales/:file', salesLimiter, async (req, res) => {
  const want = /^(\d{4}(?:-(?:0[1-9]|1[0-2]))?)\.xlsx$/.exec(req.params.file)?.[1];
  if (!want) throw new HttpError(400, 'Please choose a month or a year.');
  const all = await salesRows(req);
  if (!all) throw new HttpError(409, 'Connect a Google Sheet in Settings first.');
  const year = want.length === 4 ? Number(want) : 0;
  const inside = (day) => day && (year ? day >= `${year}-04` && day < `${year + 1}-04` : day.startsWith(want));
  const own = all.stays.filter((s) => inside(s.day));
  if (!own.length) throw new HttpError(404, `There are no stays of that ${year ? 'year' : 'month'} in the sheet.`);
  const title = (m) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const label = year ? `${title(`${year}-04`)} to ${title(`${year + 1}-03`)}` : title(want);
  const t = sum(own);
  const rs = (p) => p / 100;
  const totals = [
    [`${all.name}, sales of ${label}`], [], ['Billed', rs(t.sales)], ['Paid', rs(t.paid)], ['Still due', rs(t.due)], ['GST in the bills', rs(t.gst)], ['Discounts', rs(t.discounts)], ['Stays', t.stays], ['Stays with a bill', t.bills],
    [], ['Paid by'], ...t.methods.map((m) => [m.method, rs(m.amount)]), [],
    ...(year
      ? [['Month', 'Billed', 'Paid', 'Still due', 'GST', 'Discounts', 'Stays'], ...monthsOf(own).map((m) => [title(m.month), rs(m.sales), rs(m.paid), rs(m.due), rs(m.gst), rs(m.discounts), m.stays])]
      : [['Day', 'Billed'], ...monthOf(own, want).days.map((d) => [{ day: d.day }, rs(d.amount)])]),
  ];
  const list = all.rows.filter((r) => inside(dayOf(r[1]))).map((r) => HISTORY_HEADER.map((_, i) => r[i] ?? ''));
  const file = await xlsx([{ name: 'Totals', rows: totals }, { name: 'Stays', table: true, rows: [HISTORY_HEADER, ...list] }]);
  await recordWork(req, 'settings', 'Sales downloaded', `Excel, ${label}`);
  res.attachment(`sales-${year ? `${year}-${String(year + 1).slice(2)}` : want}.xlsx`).type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(file);
});

// GET /api/staff/history/stay-12  or  /menu-2026-10-14  -> every line of that row
const keySchema = z.string().regex(new RegExp(`^(stay-\\d{1,9}|(${Object.keys(AREAS).join('|')})-\\d{4}-\\d\\d-\\d\\d)$`));
router.get('/:key', async (req, res) => {
  res.json(await historyLines(req.user.hotelId, keySchema.parse(req.params.key)));
});

export default router;
