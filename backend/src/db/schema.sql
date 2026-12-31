-- Safe to run repeatedly: every statement is "IF NOT EXISTS".

CREATE TABLE IF NOT EXISTS hotels (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Front desk / admin logins.
CREATE TABLE IF NOT EXISTS staff (
  id             SERIAL PRIMARY KEY,
  hotel_id       INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'reception' CHECK (role IN ('admin', 'reception')),
  active         BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- qr_token is random and never changes, so the printed QR in the room stays valid.
CREATE TABLE IF NOT EXISTS rooms (
  id          SERIAL PRIMARY KEY,
  hotel_id    INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  number      TEXT NOT NULL,
  qr_token    TEXT NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, number)
);

-- One stay = one guest check-in. Guest logs in with guest_login + 6-digit code.
CREATE TABLE IF NOT EXISTS stays (
  id               SERIAL PRIMARY KEY,
  hotel_id         INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  room_id          INT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  guest_name       TEXT NOT NULL,
  guest_login      TEXT NOT NULL,
  code_hash        TEXT NOT NULL,
  -- Bumped whenever the code changes or the guest checks out, which
  -- invalidates every login token issued before.
  token_version    INT NOT NULL DEFAULT 0,
  active           BOOLEAN NOT NULL DEFAULT true,
  failed_attempts  INT NOT NULL DEFAULT 0,
  locked_until     TIMESTAMPTZ,
  checked_in_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  checked_out_at   TIMESTAMPTZ
);
-- At most one active guest per room.
CREATE UNIQUE INDEX IF NOT EXISTS stays_one_active_per_room ON stays (room_id) WHERE active;
CREATE INDEX IF NOT EXISTS stays_hotel_active ON stays (hotel_id) WHERE active;

-- Structured service requests (room cleaning, food order...) with a status.
CREATE TABLE IF NOT EXISTS requests (
  id          SERIAL PRIMARY KEY,
  hotel_id    INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  stay_id     INT NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('housekeeping', 'food', 'maintenance', 'amenities', 'other')),
  details     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS requests_hotel_status ON requests (hotel_id, status);

-- Chat messages between a guest (stay) and the front desk.
CREATE TABLE IF NOT EXISTS messages (
  id          BIGSERIAL PRIMARY KEY,
  stay_id     INT NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  sender      TEXT NOT NULL CHECK (sender IN ('guest', 'staff', 'system')),
  staff_id    INT REFERENCES staff(id) ON DELETE SET NULL,
  body        TEXT NOT NULL,
  request_id  INT REFERENCES requests(id) ON DELETE SET NULL,
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_stay_id ON messages (stay_id, id DESC);
CREATE INDEX IF NOT EXISTS messages_unread ON messages (stay_id) WHERE read_at IS NULL;

-- The "local answers" section: Wi-Fi password, nearby places, timings...
CREATE TABLE IF NOT EXISTS faqs (
  id          SERIAL PRIMARY KEY,
  hotel_id    INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  category    TEXT NOT NULL DEFAULT 'General',
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  sort_order  INT NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS faqs_hotel ON faqs (hotel_id, sort_order);

-- =====================================================================
-- v2: autopilot, departments, in-room ordering, housekeeping.
-- Written so it upgrades an existing database in place (safe to re-run).
-- =====================================================================

-- Hotel settings
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS autopilot_mode TEXT NOT NULL DEFAULT 'always';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS night_start TEXT NOT NULL DEFAULT '22:00';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS night_end TEXT NOT NULL DEFAULT '07:00';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS escalate_after_minutes INT NOT NULL DEFAULT 10;
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS require_inspection BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE hotels DROP CONSTRAINT IF EXISTS hotels_autopilot_mode_check;
ALTER TABLE hotels ADD CONSTRAINT hotels_autopilot_mode_check CHECK (autopilot_mode IN ('always', 'night', 'off'));

-- Staff roles: desk roles + department roles
ALTER TABLE staff DROP CONSTRAINT IF EXISTS staff_role_check;
ALTER TABLE staff ADD CONSTRAINT staff_role_check
  CHECK (role IN ('admin', 'reception', 'hk_manager', 'housekeeping', 'kitchen', 'maintenance'));
-- Floors a housekeeper looks after, e.g. "1,2" (used for automatic room assignment)
ALTER TABLE staff ADD COLUMN IF NOT EXISTS floors TEXT NOT NULL DEFAULT '';

-- Messages can now also come from the autopilot ("bot")
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_sender_check;
ALTER TABLE messages ADD CONSTRAINT messages_sender_check CHECK (sender IN ('guest', 'staff', 'system', 'bot'));

-- Extra words that should match an answer, e.g. "internet, net, वाईफाई"
ALTER TABLE faqs ADD COLUMN IF NOT EXISTS keywords TEXT NOT NULL DEFAULT '';

-- Requests are routed to a department and can be accepted by a staff member
ALTER TABLE requests ADD COLUMN IF NOT EXISTS department TEXT NOT NULL DEFAULT 'reception';
ALTER TABLE requests ADD COLUMN IF NOT EXISTS assigned_to INT REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE requests ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
ALTER TABLE requests ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;
UPDATE requests SET department = CASE type
    WHEN 'housekeeping' THEN 'housekeeping' WHEN 'amenities' THEN 'housekeeping'
    WHEN 'food' THEN 'kitchen' WHEN 'maintenance' THEN 'maintenance' ELSE 'reception' END
  WHERE department = 'reception' AND type <> 'other';
CREATE INDEX IF NOT EXISTS requests_hotel_dept_status ON requests (hotel_id, department, status);

-- Housekeeping status per room
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS floor TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS hk_status TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS hk_priority BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS hk_note TEXT NOT NULL DEFAULT '';
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS hk_assigned_to INT REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS hk_updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS dnd BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_hk_status_check;
ALTER TABLE rooms ADD CONSTRAINT rooms_hk_status_check CHECK (hk_status IN ('dirty', 'cleaning', 'inspect', 'ready'));
-- Rooms never stay assigned to someone who left or changed job
UPDATE rooms r SET hk_assigned_to = NULL FROM staff st
  WHERE st.id = r.hk_assigned_to AND (NOT st.active OR st.role <> 'housekeeping');
-- Floor from the room number: 105 -> 1, 1203 -> 12
UPDATE rooms SET floor = CASE WHEN number ~ '^[0-9]{3,}$' THEN left(number, length(number) - 2) ELSE '' END
  WHERE floor IS NULL;

-- Uploaded pictures (menu photos), kept in the database so no paid storage is needed
CREATE TABLE IF NOT EXISTS images (
  id          SERIAL PRIMARY KEY,
  hotel_id    INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  mime        TEXT NOT NULL,
  data        BYTEA NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- In-room dining menu. Prices are stored in paise (₹1 = 100) to avoid rounding errors.
CREATE TABLE IF NOT EXISTS menu_items (
  id           SERIAL PRIMARY KEY,
  hotel_id     INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  category     TEXT NOT NULL DEFAULT 'Food',
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  price_paise  INT NOT NULL CHECK (price_paise >= 0),
  image_id     INT REFERENCES images(id) ON DELETE SET NULL,
  veg          BOOLEAN NOT NULL DEFAULT true,
  popular      BOOLEAN NOT NULL DEFAULT false,
  available    BOOLEAN NOT NULL DEFAULT true,
  sort_order   INT NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS menu_items_hotel ON menu_items (hotel_id, sort_order);

CREATE TABLE IF NOT EXISTS orders (
  id            SERIAL PRIMARY KEY,
  hotel_id      INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  stay_id       INT NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'placed'
                CHECK (status IN ('placed', 'preparing', 'on_the_way', 'delivered', 'cancelled')),
  note          TEXT NOT NULL DEFAULT '',
  total_paise   INT NOT NULL,
  escalated_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_hotel_status ON orders (hotel_id, status);
CREATE INDEX IF NOT EXISTS orders_stay ON orders (stay_id);

-- Each line keeps the name and price at the time of ordering, so later menu
-- edits never change an old bill.
CREATE TABLE IF NOT EXISTS order_items (
  id                SERIAL PRIMARY KEY,
  order_id          INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id      INT REFERENCES menu_items(id) ON DELETE SET NULL,
  name              TEXT NOT NULL,
  unit_price_paise  INT NOT NULL,
  quantity          INT NOT NULL CHECK (quantity BETWEEN 1 AND 50)
);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items (order_id);

-- =====================================================================
-- v3: final room bill with UPI payments, restaurant table booking,
-- vehicle booking. Upgrades an existing database in place (safe to re-run).
-- =====================================================================

-- Payment details shown to guests (the hotel's own UPI QR code) and tax rates in %.
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS payment_qr_image_id INT REFERENCES images(id) ON DELETE SET NULL;
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS upi_id TEXT NOT NULL DEFAULT '';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS payee_name TEXT NOT NULL DEFAULT '';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS gstin TEXT NOT NULL DEFAULT '';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS tax_food_pct NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS tax_vehicle_pct NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS tax_other_pct NUMERIC(5,2) NOT NULL DEFAULT 0;
-- Restaurant opening hours ("HH:MM", hotel time) and how long a table booking lasts.
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS restaurant_open TEXT NOT NULL DEFAULT '12:00';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS restaurant_close TEXT NOT NULL DEFAULT '23:00';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS table_booking_minutes INT NOT NULL DEFAULT 90;

-- Vehicles the hotel offers (cars, bikes, tempo travellers...). Removed vehicles are
-- archived, never deleted, so old bookings and bills keep their details.
CREATE TABLE IF NOT EXISTS vehicles (
  id            SERIAL PRIMARY KEY,
  hotel_id      INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  plate_number  TEXT NOT NULL DEFAULT '',
  seats         INT NOT NULL DEFAULT 4 CHECK (seats BETWEEN 1 AND 60),
  driver_name   TEXT NOT NULL DEFAULT '',
  driver_phone  TEXT NOT NULL DEFAULT '',
  price_paise   INT NOT NULL DEFAULT 0 CHECK (price_paise >= 0),
  price_unit    TEXT NOT NULL DEFAULT 'hour' CHECK (price_unit IN ('hour', 'day', 'trip')),
  available     BOOLEAN NOT NULL DEFAULT true,
  archived      BOOLEAN NOT NULL DEFAULT false,
  note          TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vehicles_hotel ON vehicles (hotel_id) WHERE NOT archived;

CREATE TABLE IF NOT EXISTS vehicle_bookings (
  id           SERIAL PRIMARY KEY,
  hotel_id     INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  vehicle_id   INT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  stay_id      INT NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  starts_at    TIMESTAMPTZ NOT NULL,
  ends_at      TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
  note         TEXT NOT NULL DEFAULT '',
  price_paise  INT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'completed', 'cancelled')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vehicle_bookings_vehicle ON vehicle_bookings (vehicle_id, starts_at) WHERE status = 'confirmed';
CREATE INDEX IF NOT EXISTS vehicle_bookings_stay ON vehicle_bookings (stay_id);

-- Restaurant tables and bookings. A booking holds a table for table_booking_minutes.
CREATE TABLE IF NOT EXISTS dining_tables (
  id          SERIAL PRIMARY KEY,
  hotel_id    INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  seats       INT NOT NULL CHECK (seats BETWEEN 1 AND 30),
  active      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hotel_id, name)
);

CREATE TABLE IF NOT EXISTS table_bookings (
  id          SERIAL PRIMARY KEY,
  hotel_id    INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  table_id    INT REFERENCES dining_tables(id) ON DELETE SET NULL,
  stay_id     INT NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
  party_size  INT NOT NULL CHECK (party_size BETWEEN 1 AND 30),
  note        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'confirmed'
              CHECK (status IN ('confirmed', 'seated', 'completed', 'cancelled', 'no_show')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS table_bookings_hotel_time ON table_bookings (hotel_id, starts_at);
CREATE INDEX IF NOT EXISTS table_bookings_stay ON table_bookings (stay_id);

-- The room bill: one row per thing the guest is charged for. Amounts are in paise,
-- before tax; the tax rate is copied in when the charge is made, so later changes to
-- the rates never alter an existing bill. A discount is a negative amount.
CREATE TABLE IF NOT EXISTS charges (
  id                  SERIAL PRIMARY KEY,
  hotel_id            INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  stay_id             INT NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL CHECK (kind IN ('room_service', 'restaurant', 'vehicle', 'extra', 'discount')),
  description         TEXT NOT NULL,
  amount_paise        INT NOT NULL,
  tax_pct             NUMERIC(5,2) NOT NULL DEFAULT 0,
  tax_paise           INT NOT NULL DEFAULT 0,
  order_id            INT UNIQUE REFERENCES orders(id) ON DELETE SET NULL,
  vehicle_booking_id  INT UNIQUE REFERENCES vehicle_bookings(id) ON DELETE SET NULL,
  created_by          INT REFERENCES staff(id) ON DELETE SET NULL,
  voided_at           TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS charges_stay ON charges (stay_id);

-- Room-service orders placed before v3 become bill charges (no tax, as they were billed).
INSERT INTO charges (hotel_id, stay_id, kind, description, amount_paise, order_id, voided_at, created_at)
SELECT o.hotel_id, o.stay_id, 'room_service', 'Room service #' || o.id, o.total_paise, o.id,
       CASE WHEN o.status = 'cancelled' THEN o.updated_at END, o.created_at
  FROM orders o
 WHERE NOT EXISTS (SELECT 1 FROM charges c WHERE c.order_id = o.id);

-- Money received. A payment covers the charges linked to it (payment_charges); an
-- advance has no links and simply lowers the balance. A guest who paid by UPI
-- taps "I have paid"; the front desk confirms or rejects it. utr (the UPI reference) is optional.
CREATE TABLE IF NOT EXISTS payments (
  id            SERIAL PRIMARY KEY,
  hotel_id      INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  stay_id       INT NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  amount_paise  INT NOT NULL CHECK (amount_paise > 0),
  method        TEXT NOT NULL CHECK (method IN ('upi', 'cash', 'card', 'advance', 'other')),
  utr           TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  note          TEXT NOT NULL DEFAULT '',
  from_guest    BOOLEAN NOT NULL DEFAULT false,
  staff_id      INT REFERENCES staff(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS payments_stay ON payments (stay_id);
CREATE INDEX IF NOT EXISTS payments_pending ON payments (hotel_id) WHERE status = 'pending';
-- The same UPI reference can't be used for two payments.
CREATE UNIQUE INDEX IF NOT EXISTS payments_utr_once ON payments (hotel_id, utr) WHERE utr IS NOT NULL AND status <> 'rejected';

CREATE TABLE IF NOT EXISTS payment_charges (
  payment_id  INT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  charge_id   INT NOT NULL REFERENCES charges(id) ON DELETE CASCADE,
  PRIMARY KEY (payment_id, charge_id)
);
CREATE INDEX IF NOT EXISTS payment_charges_charge ON payment_charges (charge_id);

-- ---------- Subscriptions (managed by Signmozo on the owner page) ----------
-- paid_until: last day of paid service. NULL = no end date (e.g. your own demo
-- hotel). After paid_until the hotel keeps working for a short grace period
-- (SUBSCRIPTION_GRACE_DAYS), then stops. suspended stops it at once.
-- The hotel's own admin can never see or change these columns.
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS paid_until DATE;
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS suspended BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS monthly_fee_paise BIGINT NOT NULL DEFAULT 0 CHECK (monthly_fee_paise >= 0);
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS owner_note TEXT NOT NULL DEFAULT '';
-- Per-room plans: how many rooms the hotel may set up (NULL = no limit) and
-- the price per room per month. The hotel's admin cannot add rooms past it.
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS max_rooms INT CHECK (max_rooms IS NULL OR max_rooms >= 0);
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS room_fee_paise BIGINT NOT NULL DEFAULT 0 CHECK (room_fee_paise >= 0);

-- Every payment and change, kept forever (the Excel/CSV download comes from here).
CREATE TABLE IF NOT EXISTS subscription_log (
  id               SERIAL PRIMARY KEY,
  hotel_id         INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL,
  amount_paise     BIGINT NOT NULL DEFAULT 0 CHECK (amount_paise >= 0),
  months           INT NOT NULL DEFAULT 0 CHECK (months BETWEEN 0 AND 36),
  paid_on          DATE,
  reference        TEXT NOT NULL DEFAULT '',
  note             TEXT NOT NULL DEFAULT '',
  prev_paid_until  DATE,
  new_paid_until   DATE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS subscription_log_hotel ON subscription_log (hotel_id, created_at);
ALTER TABLE subscription_log DROP CONSTRAINT IF EXISTS subscription_log_kind_check;
ALTER TABLE subscription_log ADD CONSTRAINT subscription_log_kind_check
  CHECK (kind IN ('created', 'payment', 'date_change', 'suspended', 'resumed', 'plan_change'));

-- ---------- Guest phone, Google Sheet backup, temporary chats ----------
ALTER TABLE stays ADD COLUMN IF NOT EXISTS guest_phone TEXT NOT NULL DEFAULT '';
-- When the guest's row was copied to Signmozo's Google Sheet (NULL = still to do).
ALTER TABLE stays ADD COLUMN IF NOT EXISTS backed_up_at TIMESTAMPTZ;
-- Chats are temporary: deleted CHAT_KEEP_HOURS after checkout.
ALTER TABLE stays ADD COLUMN IF NOT EXISTS chat_deleted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS stays_backup_pending ON stays (id) WHERE backed_up_at IS NULL;
CREATE INDEX IF NOT EXISTS stays_chat_cleanup ON stays (checked_out_at) WHERE NOT active AND chat_deleted_at IS NULL;

-- ---------- After checkout: rate us on Google ----------
-- One row per checkout: its token opens the thank-you page without a login for FEEDBACK_DAYS.
-- rating, comment and submitted_at hold answers from the app's own star form (used until January 2027).
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS review_url TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS feedback (
  id            SERIAL PRIMARY KEY,
  hotel_id      INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  stay_id       INT NOT NULL UNIQUE REFERENCES stays(id) ON DELETE CASCADE,
  token         TEXT NOT NULL UNIQUE,
  rating        INT CHECK (rating BETWEEN 1 AND 5),
  comment       TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS feedback_hotel ON feedback (hotel_id, created_at DESC);

-- ---------- Swimming pool, gym and spa ----------
-- Guests book a slot. capacity = guests at the same time; price is per person
-- (0 = free, nothing on the bill). Removed ones are archived, so old bills keep their details.
CREATE TABLE IF NOT EXISTS facilities (
  id            SERIAL PRIMARY KEY,
  hotel_id      INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('pool', 'gym', 'spa')),
  name          TEXT NOT NULL,
  note          TEXT NOT NULL DEFAULT '',
  open_time     TEXT NOT NULL,
  close_time    TEXT NOT NULL,
  slot_minutes  INT NOT NULL DEFAULT 60 CHECK (slot_minutes BETWEEN 15 AND 480),
  capacity      INT NOT NULL CHECK (capacity BETWEEN 1 AND 500),
  price_paise   INT NOT NULL DEFAULT 0 CHECK (price_paise >= 0),
  active        BOOLEAN NOT NULL DEFAULT true,
  archived      BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS facilities_hotel ON facilities (hotel_id) WHERE NOT archived;

CREATE TABLE IF NOT EXISTS facility_bookings (
  id           SERIAL PRIMARY KEY,
  hotel_id     INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  facility_id  INT NOT NULL REFERENCES facilities(id) ON DELETE CASCADE,
  stay_id      INT NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  starts_at    TIMESTAMPTZ NOT NULL,
  ends_at      TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
  people       INT NOT NULL CHECK (people >= 1),
  note         TEXT NOT NULL DEFAULT '',
  price_paise  INT NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'confirmed'
               CHECK (status IN ('confirmed', 'arrived', 'completed', 'cancelled', 'no_show')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS facility_bookings_time ON facility_bookings (facility_id, starts_at);
CREATE INDEX IF NOT EXISTS facility_bookings_hotel_time ON facility_bookings (hotel_id, starts_at);
CREATE INDEX IF NOT EXISTS facility_bookings_stay ON facility_bookings (stay_id);

ALTER TABLE charges ADD COLUMN IF NOT EXISTS facility_booking_id INT UNIQUE REFERENCES facility_bookings(id) ON DELETE SET NULL;
ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_kind_check;
ALTER TABLE charges ADD CONSTRAINT charges_kind_check
  CHECK (kind IN ('room_service', 'restaurant', 'vehicle', 'facility', 'extra', 'discount'));

-- ---------- Late work: who has been alerted, and how strongly ----------
-- escalate_after_minutes: nobody accepted it. finish_after_minutes: accepted but not done, or an order not delivered.
-- escalated_at / alert_level (1 late, 2 urgent) / alerted_at (last ping) start again whenever the status changes.
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS finish_after_minutes INT NOT NULL DEFAULT 45;
ALTER TABLE requests ADD COLUMN IF NOT EXISTS alert_level INT NOT NULL DEFAULT 0;
ALTER TABLE requests ADD COLUMN IF NOT EXISTS alerted_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS alert_level INT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS alerted_at TIMESTAMPTZ;

-- ---------- History: who did what (see lib/history.js) ----------
CREATE TABLE IF NOT EXISTS activity_log (
  id          BIGSERIAL PRIMARY KEY,
  hotel_id    INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  stay_id     INT REFERENCES stays(id) ON DELETE CASCADE,
  area        TEXT NOT NULL DEFAULT 'stay',
  staff_id    INT REFERENCES staff(id) ON DELETE SET NULL,
  by_guest    BOOLEAN NOT NULL DEFAULT false,
  action      TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activity_log_hotel ON activity_log (hotel_id, id DESC);
CREATE INDEX IF NOT EXISTS activity_log_stay ON activity_log (stay_id);

-- The hotel's own sheet for finished stays, and each stay's bill as that sheet has it (jobs/historySheet.js).
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS history_sheet_id TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS hotels_history_sheet ON hotels (history_sheet_id) WHERE history_sheet_id <> '';
ALTER TABLE stays ADD COLUMN IF NOT EXISTS sheet_saved JSONB;

-- The Google Drive folder with the menu photos (only remembered, so it needn't be pasted again)
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS menu_drive_folder TEXT NOT NULL DEFAULT '';

-- Stays from before the history existed get their lines from what was stored (a stay with any line is left alone).
INSERT INTO activity_log (hotel_id, stay_id, action, detail, staff_id, by_guest, created_at)
SELECT s.hotel_id, s.id, x.action, left(x.detail, 500), x.staff_id, x.by_guest, x.at
  FROM stays s JOIN hotels h ON h.id = s.hotel_id JOIN rooms r ON r.id = s.room_id
 CROSS JOIN LATERAL (
   SELECT 'Checked in' AS action, 'Room ' || r.number AS detail, NULL::int AS staff_id, false AS by_guest, s.checked_in_at AS at
   UNION ALL SELECT 'Checked out', '', NULL, false, s.checked_out_at WHERE s.checked_out_at IS NOT NULL
   UNION ALL SELECT initcap(q.type) || ' request', q.details, NULL, true, q.created_at FROM requests q WHERE q.stay_id = s.id
   UNION ALL SELECT initcap(q.type) || ' request ' || q.status, '', q.assigned_to, false, q.updated_at
               FROM requests q WHERE q.stay_id = s.id AND q.status IN ('done', 'cancelled')
   UNION ALL SELECT 'Order #' || o.id || ' placed',
                    (SELECT string_agg(i.quantity || '× ' || i.name, ', ' ORDER BY i.id) FROM order_items i WHERE i.order_id = o.id), NULL, true, o.created_at
               FROM orders o WHERE o.stay_id = s.id
   UNION ALL SELECT 'Order #' || o.id || ' ' || o.status, '', NULL, false, o.updated_at
               FROM orders o WHERE o.stay_id = s.id AND o.status IN ('delivered', 'cancelled')
   UNION ALL SELECT 'Table booked', b.party_size || ' people, ' || to_char(b.starts_at AT TIME ZONE h.timezone, 'FMDD Mon, FMHH12:MI am')
                    || CASE WHEN b.status IN ('cancelled', 'no_show') THEN ' (' || replace(b.status, '_', '-') || ')' ELSE '' END, NULL, true, b.created_at
               FROM table_bookings b WHERE b.stay_id = s.id
   UNION ALL SELECT 'Vehicle booked', COALESCE(NULLIF(v.name, ''), v.type) || ', ' || to_char(b.starts_at AT TIME ZONE h.timezone, 'FMDD Mon, FMHH12:MI am')
                    || CASE WHEN b.status = 'cancelled' THEN ' (cancelled)' ELSE '' END, NULL, true, b.created_at
               FROM vehicle_bookings b JOIN vehicles v ON v.id = b.vehicle_id WHERE b.stay_id = s.id
   UNION ALL SELECT f.name || ' booked', b.people || ' people, ' || to_char(b.starts_at AT TIME ZONE h.timezone, 'FMDD Mon, FMHH12:MI am')
                    || CASE WHEN b.status IN ('cancelled', 'no_show') THEN ' (' || replace(b.status, '_', '-') || ')' ELSE '' END, NULL, true, b.created_at
               FROM facility_bookings b JOIN facilities f ON f.id = b.facility_id WHERE b.stay_id = s.id
   UNION ALL SELECT CASE WHEN c.kind = 'discount' THEN 'Discount given' ELSE 'Added to the bill' END,
                    c.description || ', ₹' || trim_scale(abs(c.amount_paise + c.tax_paise) / 100.0), c.created_by, false, c.created_at
               FROM charges c WHERE c.stay_id = s.id AND c.kind IN ('restaurant', 'extra', 'discount')
   UNION ALL SELECT 'Removed from the bill', c.description, NULL, false, c.voided_at
               FROM charges c WHERE c.stay_id = s.id AND c.kind IN ('restaurant', 'extra', 'discount') AND c.voided_at IS NOT NULL
   UNION ALL SELECT CASE WHEN p.from_guest THEN 'Guest says they paid' ELSE 'Payment received' END,
                    '₹' || trim_scale(p.amount_paise / 100.0) || ' (' || p.method || ')', CASE WHEN p.from_guest THEN NULL ELSE p.staff_id END, p.from_guest, p.created_at
               FROM payments p WHERE p.stay_id = s.id
   UNION ALL SELECT CASE WHEN p.status = 'confirmed' THEN 'Payment confirmed' ELSE 'Payment not received' END,
                    '₹' || trim_scale(p.amount_paise / 100.0), p.staff_id, false, p.decided_at
               FROM payments p WHERE p.stay_id = s.id AND p.decided_at IS NOT NULL AND (p.from_guest OR p.status = 'rejected')
   UNION ALL SELECT 'Feedback: ' || f.rating || ' of 5 stars', f.comment, NULL, true, f.submitted_at
               FROM feedback f WHERE f.stay_id = s.id AND f.submitted_at IS NOT NULL
 ) x
 WHERE NOT EXISTS (SELECT 1 FROM activity_log a WHERE a.stay_id = s.id)
 ORDER BY x.at, s.id;

-- ---------- Housekeeping manager (see lib/assign.js) ----------
-- auto: a request rings every housekeeper on duty. manual: it rings the manager, who gives it to one person.
-- Manual only counts while the hotel has an active hk_manager login.
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS hk_mode TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE hotels DROP CONSTRAINT IF EXISTS hotels_hk_mode_check;
ALTER TABLE hotels ADD CONSTRAINT hotels_hk_mode_check CHECK (hk_mode IN ('auto', 'manual'));
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS hk_show_name BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS duty TEXT NOT NULL DEFAULT 'on';
ALTER TABLE staff DROP CONSTRAINT IF EXISTS staff_duty_check;
ALTER TABLE staff ADD CONSTRAINT staff_duty_check CHECK (duty IN ('on', 'break', 'off'));
-- An open request with assigned_to set is waiting for that person to accept it.
-- step_at: when the current wait began (for the manager, or for that person). hk_late_at: the manager was told it is late.
ALTER TABLE requests ADD COLUMN IF NOT EXISTS step_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE requests ADD COLUMN IF NOT EXISTS hk_late_at TIMESTAMPTZ;
ALTER TABLE requests ADD COLUMN IF NOT EXISTS assign_note TEXT NOT NULL DEFAULT '';
ALTER TABLE requests ADD COLUMN IF NOT EXISTS decline_note TEXT NOT NULL DEFAULT '';
ALTER TABLE requests ADD COLUMN IF NOT EXISTS declined_by INT[] NOT NULL DEFAULT '{}';
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS hk_decline_note TEXT NOT NULL DEFAULT '';
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS hk_declined_by INT[] NOT NULL DEFAULT '{}';
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS hk_started_at TIMESTAMPTZ;
-- One line per finished room cleaning, for the daily report.
CREATE TABLE IF NOT EXISTS hk_cleanings (
  id           BIGSERIAL PRIMARY KEY,
  hotel_id     INT NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  room_id      INT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  staff_id     INT REFERENCES staff(id) ON DELETE SET NULL,
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hk_cleanings_day ON hk_cleanings (hotel_id, finished_at);

-- ---------- Changing an order before the kitchen accepts it ----------
-- edits counts the changes, so nobody accepts or overwrites a version they have not seen.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS edits INT NOT NULL DEFAULT 0;

-- ---------- Old records (see jobs/cleanup.js) ----------
-- How long finished stays are kept once they are in the hotel's own Google Sheet: 7 days for every hotel.
-- It was a choice at first (1 month to begin with), so the older choices are set to 7 days here.
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS keep_records TEXT NOT NULL DEFAULT '7d';
ALTER TABLE hotels ALTER COLUMN keep_records SET DEFAULT '7d';
UPDATE hotels SET keep_records = '7d' WHERE keep_records <> '7d';
CREATE INDEX IF NOT EXISTS requests_stay ON requests (stay_id);
-- This history line is in one of the work tabs of the hotel's sheet (lib/workTabs.js).
ALTER TABLE activity_log ADD COLUMN IF NOT EXISTS in_sheet BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS activity_log_waiting ON activity_log (hotel_id, id) WHERE NOT in_sheet;

-- ---------- Lock the tables against Supabase's public web API ----------
-- Supabase serves every table in this schema over HTTP to anyone holding the
-- project's public ("anon") key. Row-level security with no policies blocks
-- that. This server is not affected: it connects as the tables' owner.
DO $$
DECLARE t regclass;
BEGIN
  FOR t IN SELECT c.oid FROM pg_class c
            WHERE c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
              AND c.relnamespace = current_schema()::regnamespace
              AND pg_get_userbyid(c.relowner) = current_user
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- ---------- Requests of each hotel, by month (lib/usage.js) ----------
CREATE TABLE IF NOT EXISTS request_counts (
  hotel_id INTEGER NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  month    TEXT NOT NULL,
  requests BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (hotel_id, month)
);
ALTER TABLE request_counts ENABLE ROW LEVEL SECURITY;

-- ---------- Printed on bills ----------
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '';
ALTER TABLE hotels ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';
