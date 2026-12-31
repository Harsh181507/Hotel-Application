// After checkout: the thank-you page that asks the guest to rate the hotel on Google.
//   Public (no login, the link is the key):  /api/feedback/:token
import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { HttpError } from '../lib/errors.js';
import { checkedOutStayId } from '../lib/tokens.js';

export const FEEDBACK_DAYS = 14;

const newToken = () => crypto.randomBytes(18).toString('base64url');

// Called at checkout. Returns the page's token (one page per stay).
export async function createFeedbackForm(db, hotelId, stayId) {
  const { rows: [f] } = await db.query(
    `INSERT INTO feedback (hotel_id, stay_id, token) VALUES ($1, $2, $3)
     ON CONFLICT (stay_id) DO UPDATE SET stay_id = EXCLUDED.stay_id RETURNING token`,
    [hotelId, stayId, newToken()],
  );
  return f.token;
}

export const publicFeedback = Router();
// Per IP, and all guests on the hotel Wi-Fi share one.
publicFeedback.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }));

// POST /api/feedback/ended  { session }  -> the page of a guest whose phone was off or locked at
// checkout. The old login no longer opens anything else. { feedback: null } if it did not end by checkout.
publicFeedback.post('/ended', async (req, res) => {
  const { session } = z.object({ session: z.string().max(2000) }).parse(req.body);
  const stayId = await checkedOutStayId(session);
  const { rows: [f] } = stayId
    ? await query(`SELECT token, hotel_id FROM feedback WHERE stay_id = $1 AND created_at > now() - interval '${FEEDBACK_DAYS} days'`, [stayId])
    : { rows: [] };
  res.locals.hotelId = f?.hotel_id;
  res.json({ feedback: f?.token ?? null });
});

publicFeedback.get('/:token', async (req, res) => {
  const token = z.string().regex(/^[\w-]{20,40}$/).safeParse(req.params.token);
  const { rows: [f] } = token.success ? await query(
    `SELECT f.created_at < now() - interval '${FEEDBACK_DAYS} days' AS expired, f.hotel_id, s.guest_name, h.name AS hotel_name, h.review_url
       FROM feedback f JOIN stays s ON s.id = f.stay_id JOIN hotels h ON h.id = f.hotel_id
      WHERE f.token = $1`,
    [token.data],
  ) : { rows: [] };
  if (!f) throw new HttpError(404, 'This link is not valid.');
  res.locals.hotelId = f.hotel_id;
  // Every guest gets the same link, happy or not: Google does not allow asking only the happy ones.
  res.json({ hotelName: f.hotel_name, guestName: f.guest_name.split(' ')[0], reviewUrl: f.expired ? null : f.review_url || null });
});
