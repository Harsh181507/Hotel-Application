// Guest feedback after checkout.
//   Public (no login, the link is the key):  /api/feedback/:token
//   Front desk:                              /api/staff/feedback
import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { HttpError } from '../lib/errors.js';
import { emitToStaff } from '../lib/realtime.js';
import { record } from '../lib/history.js';
import { requireRoles, requireStaff, userLimiter } from '../middleware/auth.js';

export const FEEDBACK_DAYS = 14;
// 4 or 5 stars: the guest is invited to post a public review (if the hotel set a link).
// 1 to 3 stars: the feedback stays private and the front desk is alerted.
export const HAPPY_RATING = 4;

const newToken = () => crypto.randomBytes(18).toString('base64url');

// Called at checkout. Returns the form's token (one form per stay).
export async function createFeedbackForm(db, hotelId, stayId) {
  const { rows: [f] } = await db.query(
    `INSERT INTO feedback (hotel_id, stay_id, token) VALUES ($1, $2, $3)
     ON CONFLICT (stay_id) DO UPDATE SET stay_id = EXCLUDED.stay_id RETURNING token`,
    [hotelId, stayId, newToken()],
  );
  return f.token;
}

const FORM_SELECT = `SELECT f.id, f.hotel_id, f.stay_id, f.rating, f.comment, f.submitted_at, f.created_at,
         f.created_at < now() - interval '${FEEDBACK_DAYS} days' AS expired,
         s.guest_name, r.number AS room_number, h.name AS hotel_name, h.review_url
    FROM feedback f JOIN stays s ON s.id = f.stay_id JOIN rooms r ON r.id = s.room_id
    JOIN hotels h ON h.id = f.hotel_id
   WHERE f.token = $1`;

const token = z.string().regex(/^[\w-]{20,40}$/);
async function formOf(raw) {
  const parsed = token.safeParse(raw);
  const { rows: [f] } = parsed.success ? await query(FORM_SELECT, [parsed.data]) : { rows: [] };
  if (!f) throw new HttpError(404, 'This feedback link is not valid.');
  return f;
}
const publicForm = (f) => ({
  hotelName: f.hotel_name,
  guestName: f.guest_name.split(' ')[0],
  submitted: Boolean(f.submitted_at),
  expired: f.expired && !f.submitted_at,
  rating: f.rating,
  // Only offered to happy guests, after they answered.
  reviewUrl: f.submitted_at && f.rating >= HAPPY_RATING ? f.review_url || null : null,
});

export const publicFeedback = Router();
publicFeedback.use(rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));

publicFeedback.get('/:token', async (req, res) => {
  res.json(publicForm(await formOf(req.params.token)));
});

publicFeedback.post('/:token', async (req, res) => {
  const { rating, comment } = z.object({
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().max(1000).default(''),
  }).parse(req.body);
  const f = await formOf(req.params.token);
  if (f.submitted_at) throw new HttpError(409, 'Thank you, we already have your feedback.');
  if (f.expired) throw new HttpError(410, 'This feedback link has expired.');
  const { rowCount } = await query(
    'UPDATE feedback SET rating = $2, comment = $3, submitted_at = now() WHERE id = $1 AND submitted_at IS NULL',
    [f.id, rating, comment],
  );
  if (!rowCount) throw new HttpError(409, 'Thank you, we already have your feedback.');
  await record({ hotelId: f.hotel_id, stayId: f.stay_id, byGuest: true, action: `Feedback: ${rating} of 5 stars`, detail: comment });
  emitToStaff(f.hotel_id, 'feedback:new', {
    id: f.id, rating, comment, guestName: f.guest_name, roomNumber: f.room_number, happy: rating >= HAPPY_RATING,
  });
  res.json(publicForm({ ...f, rating, submitted_at: new Date() }));
});

// ---------- Front desk ----------
export const staffFeedback = Router();
staffFeedback.use(requireStaff, userLimiter, requireRoles('admin', 'reception'));

// GET /api/staff/feedback?days=30  -> summary + the latest forms (answered and waiting)
staffFeedback.get('/', async (req, res) => {
  const days = z.coerce.number().int().min(1).max(365).default(30).parse(req.query.days);
  const { rows: [sum] } = await query(
    `SELECT count(*) FILTER (WHERE submitted_at IS NOT NULL)::int AS answered,
            count(*)::int AS sent,
            round(avg(rating), 1)::float AS average,
            count(*) FILTER (WHERE rating >= ${HAPPY_RATING})::int AS happy,
            count(*) FILTER (WHERE rating < ${HAPPY_RATING})::int AS unhappy
       FROM feedback WHERE hotel_id = $1 AND created_at > now() - make_interval(days => $2)`,
    [req.user.hotelId, days],
  );
  const { rows } = await query(
    `SELECT f.id, f.token, f.rating, f.comment, f.created_at, f.submitted_at,
            f.created_at < now() - interval '${FEEDBACK_DAYS} days' AS expired,
            s.guest_name, r.number AS room_number
       FROM feedback f JOIN stays s ON s.id = f.stay_id JOIN rooms r ON r.id = s.room_id
      WHERE f.hotel_id = $1 AND f.created_at > now() - make_interval(days => $2)
      ORDER BY COALESCE(f.submitted_at, f.created_at) DESC LIMIT 200`,
    [req.user.hotelId, days],
  );
  res.json({ ...sum, days, happyRating: HAPPY_RATING, items: rows });
});
