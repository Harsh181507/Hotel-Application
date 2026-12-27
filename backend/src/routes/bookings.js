// Restaurant tables, vehicles and pool/gym/spa for staff:
//   /api/staff/tables/...    front desk sets up tables; front desk + kitchen handle bookings
//   /api/staff/vehicles/...  front desk manages the vehicles and their bookings
//   /api/staff/facilities/...  front desk manages the pool, gym and spa and their bookings
import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { requireRoles, requireStaff, userLimiter } from '../middleware/auth.js';
import {
  addSampleTables, addTable, deleteTable, listTableBookings, listTables, setTableBookingStatus, TABLE_BOOKING_STATUSES, updateTable,
} from '../lib/tables.js';
import {
  archiveVehicle, listVehicleBookings, listVehicles, PRICE_UNITS, saveVehicle, setVehicleBookingStatus,
} from '../lib/vehicles.js';
import {
  addSampleFacilities, archiveFacility, FACILITY_BOOKING_STATUSES, FACILITY_KINDS, listFacilities, listFacilityBookings, saveFacility, setFacilityBookingStatus,
} from '../lib/facilities.js';
import { recordWork } from '../lib/history.js';
import { rupees } from '../lib/billing.js';
import { hhmm, hotelNow, isoDate } from '../lib/hoteltime.js';

const id = z.coerce.number().int().positive();
const desk = requireRoles('admin', 'reception');
const dateQuery = z.object({ date: isoDate.optional() });
const dayOf = async (req) => dateQuery.parse(req.query).date ?? (await hotelNow({ query }, req.user.hotelId)).today;

// ---------- Restaurant tables ----------

export const tablesRouter = Router();
tablesRouter.use(requireStaff, userLimiter, requireRoles('admin', 'reception', 'kitchen'));

// GET /api/staff/tables/bookings?date=2026-10-14  (default: today, hotel time)
tablesRouter.get('/bookings', async (req, res) => {
  res.json(await listTableBookings(req.user.hotelId, { date: await dayOf(req) }));
});

// PATCH /api/staff/tables/bookings/:id  { status: seated|completed|cancelled|no_show|confirmed }
tablesRouter.patch('/bookings/:id', async (req, res) => {
  const { status } = z.object({ status: z.enum(TABLE_BOOKING_STATUSES) }).parse(req.body);
  res.json(await setTableBookingStatus(req.user.hotelId, id.parse(req.params.id), status, { staffId: req.user.id }));
});

// GET /api/staff/tables
tablesRouter.get('/', async (req, res) => {
  res.json(await listTables(req.user.hotelId));
});

const tableSchema = z.object({ name: z.string().trim().min(1).max(30), seats: z.number().int().min(1).max(30) });

// POST /api/staff/tables  { name, seats }
tablesRouter.post('/', desk, async (req, res) => {
  const t = tableSchema.parse(req.body);
  const added = await addTable(req.user.hotelId, t);
  await recordWork(req, 'tables', 'Table added', `${t.name}, ${t.seats} seats`);
  res.status(201).json(added);
});

// POST /api/staff/tables/sample  -> 10 starter tables (only when there are none)
tablesRouter.post('/sample', desk, async (req, res) => {
  const added = await addSampleTables(req.user.hotelId);
  await recordWork(req, 'tables', 'Starter tables added');
  res.status(201).json(added);
});

// PATCH /api/staff/tables/:id  { name?, seats?, active? }
tablesRouter.patch('/:id', desk, async (req, res) => {
  const t = tableSchema.partial().extend({ active: z.boolean().optional() }).parse(req.body);
  const table = await updateTable(req.user.hotelId, id.parse(req.params.id), t);
  await recordWork(req, 'tables', 'Table changed', `${table.name}, ${table.seats} seats${table.active ? '' : ', not in use'}`);
  res.json(table);
});

// DELETE /api/staff/tables/:id
tablesRouter.delete('/:id', desk, async (req, res) => {
  const table = await deleteTable(req.user.hotelId, id.parse(req.params.id));
  await recordWork(req, 'tables', 'Table deleted', table.name);
  res.status(204).end();
});

// ---------- Vehicles ----------

export const vehiclesRouter = Router();
vehiclesRouter.use(requireStaff, userLimiter, desk);

// GET /api/staff/vehicles/bookings?date=2026-10-14  (default: today, hotel time)
vehiclesRouter.get('/bookings', async (req, res) => {
  res.json(await listVehicleBookings(req.user.hotelId, { date: await dayOf(req) }));
});

// PATCH /api/staff/vehicles/bookings/:id  { status: completed|cancelled }
vehiclesRouter.patch('/bookings/:id', async (req, res) => {
  const { status } = z.object({ status: z.enum(['completed', 'cancelled']) }).parse(req.body);
  res.json(await setVehicleBookingStatus(req.user.hotelId, id.parse(req.params.id), status, { staffId: req.user.id }));
});

// GET /api/staff/vehicles
vehiclesRouter.get('/', async (req, res) => {
  res.json(await listVehicles(req.user.hotelId));
});

const vehicleSchema = z.object({
  type: z.string().trim().min(1).max(40),
  name: z.string().trim().max(80).default(''),
  plateNumber: z.string().trim().toUpperCase().max(20).default(''),
  seats: z.number().int().min(1).max(60).default(4),
  driverName: z.string().trim().max(80).default(''),
  driverPhone: z.string().trim().regex(/^[0-9+\-\s()]{0,20}$/, 'phone number: digits only').default(''),
  pricePaise: z.number().int().min(0).max(100_000_000),
  priceUnit: z.enum(PRICE_UNITS),
  available: z.boolean().default(true),
  note: z.string().trim().max(200).default(''),
});

const vehicleText = (v) => `${v.name || v.type}${v.plateNumber ? ` ${v.plateNumber}` : ''}, ${rupees(v.pricePaise)} per ${v.priceUnit}${v.available ? '' : ', not available'}`;

// POST /api/staff/vehicles  { type, name, plateNumber, seats, driverName, driverPhone, pricePaise, priceUnit, available, note }
vehiclesRouter.post('/', async (req, res) => {
  const v = await saveVehicle(req.user.hotelId, vehicleSchema.parse(req.body));
  await recordWork(req, 'vehicles', 'Vehicle added', vehicleText(v));
  res.status(201).json(v);
});

// PUT /api/staff/vehicles/:id  (same fields)
vehiclesRouter.put('/:id', async (req, res) => {
  const v = await saveVehicle(req.user.hotelId, vehicleSchema.parse(req.body), id.parse(req.params.id));
  await recordWork(req, 'vehicles', 'Vehicle changed', vehicleText(v));
  res.json(v);
});

// DELETE /api/staff/vehicles/:id  -> removed from the list (kept for old bills)
vehiclesRouter.delete('/:id', async (req, res) => {
  const v = await archiveVehicle(req.user.hotelId, id.parse(req.params.id));
  await recordWork(req, 'vehicles', 'Vehicle removed', v.name || v.type);
  res.status(204).end();
});

// ---------- Swimming pool, gym and spa ----------

export const facilitiesRouter = Router();
facilitiesRouter.use(requireStaff, userLimiter, desk);

// GET /api/staff/facilities/bookings?date=2026-10-14  (default: today, hotel time)
facilitiesRouter.get('/bookings', async (req, res) => {
  res.json(await listFacilityBookings(req.user.hotelId, { date: await dayOf(req) }));
});

// PATCH /api/staff/facilities/bookings/:id  { status: arrived|completed|cancelled|no_show|confirmed }
facilitiesRouter.patch('/bookings/:id', async (req, res) => {
  const { status } = z.object({ status: z.enum(FACILITY_BOOKING_STATUSES) }).parse(req.body);
  res.json(await setFacilityBookingStatus(req.user.hotelId, id.parse(req.params.id), status, { staffId: req.user.id }));
});

// GET /api/staff/facilities
facilitiesRouter.get('/', async (req, res) => {
  res.json(await listFacilities(req.user.hotelId));
});

const facilitySchema = z.object({
  kind: z.enum(FACILITY_KINDS),
  name: z.string().trim().min(1).max(60),
  note: z.string().trim().max(200).default(''),
  open: hhmm,
  close: hhmm,
  minutes: z.number().int().min(15).max(480),
  capacity: z.number().int().min(1).max(500),
  pricePaise: z.number().int().min(0).max(4_000_000), // x 500 people still fits the bill
  active: z.boolean().default(true),
});

const facilityText = (f) => `${f.name}, ${f.open} to ${f.close}, ${f.pricePaise ? `${rupees(f.pricePaise)} per person` : 'free'}, ${f.active ? 'open for booking' : 'switched off'}`;

// POST /api/staff/facilities  { kind, name, note, open, close, minutes, capacity, pricePaise, active }
facilitiesRouter.post('/', async (req, res) => {
  const f = await saveFacility(req.user.hotelId, facilitySchema.parse(req.body));
  await recordWork(req, 'facilities', 'Added', facilityText(f));
  res.status(201).json(f);
});

// POST /api/staff/facilities/sample  -> a pool, a gym and a spa, switched off (only when there are none)
facilitiesRouter.post('/sample', async (req, res) => {
  const added = await addSampleFacilities(req.user.hotelId);
  await recordWork(req, 'facilities', 'Pool, gym and spa added', 'switched off until you open them');
  res.status(201).json(added);
});

// PUT /api/staff/facilities/:id  (same fields)
facilitiesRouter.put('/:id', async (req, res) => {
  const f = await saveFacility(req.user.hotelId, facilitySchema.parse(req.body), id.parse(req.params.id));
  await recordWork(req, 'facilities', 'Changed', facilityText(f));
  res.json(f);
});

// DELETE /api/staff/facilities/:id  -> removed from the list (kept for old bills)
facilitiesRouter.delete('/:id', async (req, res) => {
  const f = await archiveFacility(req.user.hotelId, id.parse(req.params.id));
  await recordWork(req, 'facilities', 'Removed', f.name);
  res.status(204).end();
});
