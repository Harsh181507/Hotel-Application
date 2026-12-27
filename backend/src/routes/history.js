// History and the hotel's own Google Sheet (admin): /api/staff/history/...
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireRoles, requireStaff, userLimiter } from '../middleware/auth.js';
import { AREAS, historyLines, listHistory, recordWork } from '../lib/history.js';
import { appendTo, backupSheetId, googleReady, isPublicSheet, serviceAccountEmail } from '../lib/googleSheets.js';
import { HISTORY_HEADER, historySheetState, saveHotelHistory, setHistorySheet } from '../jobs/historySheet.js';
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

// GET /api/staff/history/stay-12  or  /menu-2026-10-14  -> every line of that row
const keySchema = z.string().regex(new RegExp(`^(stay-\\d{1,9}|(${Object.keys(AREAS).join('|')})-\\d{4}-\\d\\d-\\d\\d)$`));
router.get('/:key', async (req, res) => {
  res.json(await historyLines(req.user.hotelId, keySchema.parse(req.params.key)));
});

export default router;
