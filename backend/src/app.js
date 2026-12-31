// Builds the Express app: security headers, CORS, JSON parsing, routes.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { query } from './db/pool.js';
import { getBill } from './lib/billing.js';
import { stayOfBillPath } from './lib/billlink.js';
import { billPdf } from './lib/billpdf.js';
import { getPhoto } from './lib/photos.js';
import { countRequests } from './lib/usage.js';
import { wakeAfterChanges } from './lib/wake.js';
import authRoutes from './routes/auth.js';
import guestRoutes from './routes/guest.js';
import staffRoutes from './routes/staff.js';
import historyRoutes from './routes/history.js';
import housekeepingRoutes from './routes/housekeeping.js';
import diningRoutes from './routes/dining.js';
import billingRoutes from './routes/billing.js';
import ownerRoutes from './routes/owner.js';
import { publicFeedback } from './routes/feedback.js';
import { tablesRouter, vehiclesRouter, facilitiesRouter } from './routes/bookings.js';
import { errorHandler } from './middleware/errorHandler.js';

// The built website (npm run build in /frontend). When it exists, this server
// also serves the website, so everything runs on one address (used on Render).
const websiteDir = fileURLToPath(new URL('../../frontend/dist', import.meta.url));

export function createApp() {
  const app = express();
  const serveWebsite = existsSync(websiteDir);

  // Behind a hosting proxy (Render, Railway, Nginx...) this makes req.ip the
  // real visitor IP, which the login rate limiter relies on.
  app.set('trust proxy', 1);
  app.use(countRequests);

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        // Google Fonts (stylesheet + font files) used by the website.
        'style-src': ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
        'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
        // QR codes are generated as data: images.
        'img-src': ["'self'", 'data:'],
      },
    },
  }));
  app.use(cors({ origin: config.allowedOrigins, credentials: true }));
  // Menu photo uploads are bigger than normal requests; everything else stays small.
  app.use('/api/staff/dining/images', express.json({ limit: '750kb' }));
  app.use(express.json({ limit: '50kb' }));

  app.use(wakeAfterChanges);

  // Used by hosting platforms to check the server is alive, every few seconds.
  // The database is asked at most every 5 minutes, but again at once after a failure.
  let databaseOk = -Infinity;
  app.get('/health', async (_req, res) => {
    if (Date.now() - databaseOk > 5 * 60_000) {
      await query('SELECT 1');
      databaseOk = Date.now();
    }
    res.json({ ok: true });
  });

  // Menu photos are public (they're shown on the guest menu) and never change.
  app.get('/api/images/:id', async (req, res) => {
    const imageId = Number(req.params.id);
    const img = Number.isInteger(imageId) && imageId > 0 && imageId < 2 ** 31 ? await getPhoto(imageId) : null;
    if (!img) return res.status(404).json({ error: 'Not found' });
    res.locals.hotelId = img.hotel_id;
    res.set({ 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'Cross-Origin-Resource-Policy': 'cross-origin' });
    res.send(img.data);
  });

  // The PDF bill a guest gets on WhatsApp. No login: the link itself is the key (lib/billlink.js).
  app.get('/bill/:code', rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false }), async (req, res) => {
    const stayId = stayOfBillPath(req.path);
    const { rows: [stay] } = stayId ? await query('SELECT hotel_id FROM stays WHERE id = $1', [stayId]) : { rows: [] };
    res.locals.hotelId = stay?.hotel_id;
    const bill = stay && await getBill(stay.hotel_id, stayId);
    res.set({ 'X-Robots-Tag': 'noindex', 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
    if (!bill?.pdf) return res.status(404).type('text/plain').send('This bill is no longer online. Please ask the hotel for a copy.');
    res.removeHeader('Content-Security-Policy'); // some browsers do not show a PDF with it
    res.set({ 'Content-Disposition': `inline; filename="${bill.pdfName}"`, 'Cross-Origin-Resource-Policy': 'cross-origin' });
    res.type('application/pdf').send(billPdf(bill));
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/owner', ownerRoutes);
  app.use('/api/guest', guestRoutes);
  app.use('/api/feedback', publicFeedback);
  // The more specific /api/staff/... routers go first.
  app.use('/api/staff/housekeeping', housekeepingRoutes);
  app.use('/api/staff/dining', diningRoutes);
  app.use('/api/staff/billing', billingRoutes);
  app.use('/api/staff/tables', tablesRouter);
  app.use('/api/staff/vehicles', vehiclesRouter);
  app.use('/api/staff/facilities', facilitiesRouter);
  app.use('/api/staff/history', historyRoutes);
  app.use('/api/staff', staffRoutes);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  if (serveWebsite) {
    // Files with a hash in their name never change, so browsers may cache them for a year.
    app.use('/assets', express.static(`${websiteDir}/assets`, { immutable: true, maxAge: '1y' }));
    app.use(express.static(websiteDir, { index: false }));
    // Any other page (/desk, /guest/?room=...) is handled by the React app.
    app.get('/{*page}', (_req, res) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile(`${websiteDir}/index.html`);
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({ name: 'Hotel Concierge API by Signmozo', status: 'running', health: '/health' });
    });
  }

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);
  return app;
}
