# Hotel Concierge

Hotel guest app + staff app:

- **Guests** (scan the room QR): local answers (Wi-Fi, nearby places…), in-room dining, live chat with reception.
- **Night-desk autopilot**: answers guests from your Answers list and turns "please send 2 towels" / "AC kharab hai"
  into tasks for the right team, by itself, day and night. Free: no AI service.
- **Departments**: housekeeping, kitchen and maintenance each get only their own tasks, with alerts and
  late warnings. Not accepted in time (default 10 minutes): red bar for the front desk and admin, and the department is
  pinged again. Accepted but not done (default 45 minutes): the person who has it is pinged too. After twice the time: urgent.
- **In-room dining**: menu with photos, cart, kitchen screen, live order status, running bill.
- **Housekeeping board**: Dirty → Cleaning → Ready, "Do not disturb", automatic assignment by floor.
- **Housekeeping manager** (optional login, housekeeping only): an Auto / Manual switch. Auto rings every housekeeper on
  duty and the first to accept takes the job. Manual rings the manager, who gives it to one housekeeper by name; only that
  person is rung. Nobody chosen in 3 minutes: the app chooses. Housekeepers set On duty / Break / Off duty and can hand a job
  back with a reason; the manager checks cleaned rooms and sees today's report. Guests see "Ravi is coming" (Settings).
- **Restaurant table booking**: guests pick day, time and party size; confirmed instantly if a table is free.
- **Vehicle booking**: the hotel lists its cars/bikes with driver and price; guests book a time slot, taken slots show as booked.
- **Swimming pool, gym and spa**: the hotel sets hours, slot length, how many guests fit and a price (or free); guests book a slot and any price goes on the room bill.
- **Final room bill**: room service, restaurant, vehicles, extras, GST, discount and advance, each item Paid / Unpaid.
- **Bill on WhatsApp**: "Send on WhatsApp" on a bill opens WhatsApp with a message to the guest: the total and a private link to the bill as a PDF, or the PDF file itself; the staff member presses Send. The PDF is not stored: the server draws it from the bill each time the link is opened. The link stops working when the stay is deleted from the app (7 days after check-out, once it is paid and in the Google Sheet). When an admin checks a guest out, the final bill is also downloaded as a PDF by itself (Room-101-Asha-Sample.pdf). The window to send it on WhatsApp then opens.
  The hotel types its UPI ID once; the app makes a QR with the exact amount and a button that opens the guest's UPI app.
  The guest taps "I have paid", the front desk confirms the money arrived, or records cash or card (no payment fees). Printable at check-out.
- **Android app** (native Kotlin) for guests and staff: a built-in QR scanner for guests, and real
  notifications for staff even while the phone is in a pocket.

```
anemos-concierge/
  package.json   <- run everything from here
  backend/       API, database, live chat server   (see backend/README.md)
  frontend/      website for guests and staff      (see frontend/README.md)
  android-app/   Android app in Kotlin             (see android-app/README.md)
  builds/        HotelConcierge.apk, the ready-to-install Android app
```

## First time on a computer

Needs **Node.js 20+** and **Docker Desktop** (open and running).

```bash
npm run setup
```

Installs everything, creates the settings file `backend/.env` (with a new secret key),
starts the database, creates tables and demo data. Takes a few minutes the first time.

## Every day

1. Open **Docker Desktop** and wait until it's running.
2. Open a terminal in this folder and run:
   ```bash
   npm run dev
   ```
   This starts the database, the API (port 4000) and the website (port 5173) together.
3. Open http://localhost:5173/desk and log in (demo: `admin@anemos.local` / `ChangeMe123!`).
4. First steps as admin: **Team** → add housekeepers (with their floors), kitchen and maintenance staff ·
   **Menu** → "Load a sample Indian menu" and edit it · **Settings** → choose when the autopilot replies.

Stop everything: **Ctrl + C** in that window. (The database keeps running in Docker; `npm run db:stop` stops it.)

## Who sees what

| Role | Screens |
|---|---|
| Admin | Everything, plus Team and Settings |
| Front desk | Inbox (chats), Tasks, Orders, Housekeeping, Rooms, Bills, Tables, Vehicles, Pool & spa, Menu, Answers |
| Housekeeping manager | Tasks (housekeeping only), Housekeeping, Housekeepers (who is on duty, today's report) |
| Housekeeping | My rooms (to clean), Tasks (towels, cleaning…) |
| Kitchen | Orders (kitchen screen), Tasks, Table bookings, Menu (sold-out switches only) |
| Maintenance | Tasks (repairs) |

Department staff never see guest chats. Staff can log in with a username (no email needed).

## Android app

`builds/HotelConcierge.apk` is the app for guests **and** staff. Copy it to a phone and open it to install
(allow "install unknown apps" once).

- **Guests** tap *I'm a guest* and scan the room QR with the app's own scanner. (Guests without the app can
  still scan the QR with the phone camera and use the website.)
- **Staff** tap *Hotel staff* and log in. While logged in, a small **"On duty"** notification keeps the app
  connected so new chats, tasks and orders ring the phone even when the app is closed.

It connects to the live server on Render; staff of another hotel tap **Change** on the login screen.
To build it yourself (Android Studio), see **[android-app/README.md](android-app/README.md)**.

## Putting it online

See **[DEPLOY.md](DEPLOY.md)** for step-by-step Render instructions.

## Tests (run while `npm run dev` is running, in a second terminal)

| Command | What it checks |
|--|--|
| `npm test` | Logins, check-in, chat both ways, requests, check-out (11 checks) |
| `npm run test:features` | Autopilot, department tasks and permissions, late alerts step by step, ordering, housekeeping (21 checks) |
| `npm run test:housekeeping` | Housekeeping manager: Auto / Manual, giving jobs, handing back, 3-minute backup, report. Run it in `backend`, with the server started with `ESCALATION_INTERVAL_MS=1000` |
| `npm run test:wake` | Background jobs: no constant checking of the database, alerts and subscription end still on time. Run it in `backend`; practice database only |
| `npm run test:start` | The combined list request gives every role exactly its own lists. Run it in `backend` |
| `npm run test:usage` | Requests of each hotel are counted. Run it in `backend` with OWNER_PASSWORD |
| `npm run test:billshare` | Bill on WhatsApp: PDF, private link and message. Run it in `backend` |
| `npm run test:bookings` | Room bill with GST/discount/advance, UPI payments, table, vehicle and pool/gym/spa booking (31 checks) |
| `npm run test:matcher` | The autopilot understands 31 real-style guest messages (English, Hinglish, Hindi, typos) |
| `npm run test:load` | 50 guests chatting at the same time: speed, nothing lost, privacy between guests |

## Other commands

| Command | What it does |
|---|---|
| `npm run build` | Builds the website for going live (creates `frontend/dist`) |
| `npm run db` / `npm run db:stop` | Starts / stops only the database |
