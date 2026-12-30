# Deploying to Render

Render runs **one web service** (API + live chat + website). The PostgreSQL database is hosted
on **Supabase** (free, always on, Singapore), because Render deletes its free databases after 30 days.
The web service is described in `render.yaml`, so Render sets it up for you.

## 0. Create the database (Supabase, free)

1. Sign up at https://supabase.com and click **New project**.
   - Region: **Southeast Asia (Singapore)**, the same city as the Render service, so it stays fast.
   - Database password: click **Generate a password** and **write it down**.
2. When the project is ready, click **Connect** (top of the page) → **Connection string** →
   **Session pooler**. Copy the string; it looks like
   `postgresql://postgres.abcd1234:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`
3. Replace `[YOUR-PASSWORD]` with the password from step 1. This is your `DATABASE_URL`.
   Keep it secret: anyone with it can read and change the hotel's data.

Use the **Session pooler** string, not "Direct connection": Render can't reach the direct one.
You don't need to create any tables. The app creates them, the admin login and sample rooms on its first start.

## 1. Put the code on GitHub

1. Sign in at https://github.com and click **New repository**.
   - Name: `anemos-concierge`, choose **Private**.
   - Do **not** tick "Add a README" (the project already has one).
2. In a terminal in this folder (`Downloads\anemos-concierge`), run, using **your** GitHub username:
   ```bash
   git remote add origin https://github.com/YOUR-USERNAME/anemos-concierge.git
   git push -u origin main
   ```
   A browser window asks you to sign in to GitHub the first time. That's normal.

`.env` (your secrets) and `node_modules` are never uploaded; `.gitignore` excludes them.

## 2. Create the app on Render

1. Go to https://dashboard.render.com and sign up / log in **with GitHub**.
2. Click **New → Blueprint**, pick the `anemos-concierge` repository and connect it.
3. Render reads `render.yaml` and shows the web service `hotel-demo`.
4. It asks for three values:
   - `DATABASE_URL`: the Supabase connection string from step 0
   - `SEED_ADMIN_EMAIL`: your front-desk login email
   - `SEED_ADMIN_PASSWORD`: a strong password (8+ characters). **Write it down.**
5. Click **Apply**. The first deploy takes about 5 minutes. Watch the **Logs** tab; it's done when you see
   `API ready on http://localhost:10000` and the service shows **Live**.

## 3. Use it

- Your address is shown at the top of the service page, e.g. `https://hotel-demo.onrender.com`
  (Render adds a few letters if that name is taken).
- Front desk: `https://<your-address>/desk` → log in with the email and password from step 2.
- **Rooms → QR** on each room → **Download QR** → print and place in the room.
- Edit the sample answers (Wi-Fi password etc.) in **Answers**, and add or remove rooms in **Rooms**.

## 3b. Selling to hotels: subscriptions (owner page)

Only you use this page. Set **OWNER_PASSWORD** on Render (Environment →
Add variable, 12+ characters, keep it secret) and open `https://<your-address>/owner`.

- **New hotel**: creates the hotel and its first admin login, with a paid-until
  date. Give the login details it shows to the hotel.
- **Rooms allowed + price per room**: the hotel's admin can add rooms only up
  to this number (website and Android app). The monthly fee is worked out as
  rooms × price; type a different amount for a discount. Change it any time
  with **Edit**; every change is kept in the history. Empty = no limit.
- **Record payment** when a hotel pays you (amount, months, date, UPI/bank
  reference). The new end date is worked out for you:
  - paid on time or early → the months are added to the current end date;
  - paid after it ended → the months count from the payment day.
- **Suspend / Resume**: stops a hotel at once (staff, Android app and guests,
  including anyone already logged in) until you press Resume, whatever the date.
- **Download Excel (CSV)**: every payment and change, for your accounts.

Automatic: 7 days before the end date the hotel's front desk sees a reminder.
After the end date the hotel keeps working for `SUBSCRIPTION_GRACE_DAYS`
(default 3), then stops by itself until you record a payment. Nothing is ever
deleted. A hotel with **No end date** (e.g. your own demo) never stops.
Hotel admins cannot see or change any of this.

## 3c. Guest backup to Google Sheets, temporary chats

Every check-in (date, hotel, room, guest name, phone, guest ID) is copied to
one Google Sheet in your Drive, for all your hotels. If Google is down, the
server keeps trying every minute, so no guest is lost. Changing a guest's name
or phone adds a new row. Guest chats are deleted 24 hours after checkout
(`CHAT_KEEP_HOURS`). What else is deleted, and when: see 3d.

Set it up once (about 10 minutes):

1. Make a Google Sheet in your Drive, e.g. "Hotel Concierge guests". Add a tab
   named **Guests**. Copy the sheet's id from its link:
   `docs.google.com/spreadsheets/d/`**`<this part>`**`/edit`.
2. Go to console.cloud.google.com, create a project, and switch on the
   **Google Sheets API** (APIs & Services, Library).
3. APIs & Services, Credentials, Create credentials, **Service account**. Open
   it, Keys, Add key, JSON. A key file downloads. Keep it private.
4. In the sheet, press **Share** and add the service account's e-mail
   (`...@...iam.gserviceaccount.com`, it is in the key file) as **Editor**.
5. On Render, Environment: set `GOOGLE_SHEET_ID` to the id from step 1 and
   `GOOGLE_SERVICE_ACCOUNT_JSON` to the whole contents of the key file.
   Save; Render restarts the app.

The owner page shows whether the backup is on, when it last saved, and any
error (for example "share the sheet with ..."). Guests' phone numbers are
personal data: tell hotels to mention to guests that their name and number
are kept by the hotel's service provider.

## 3d. History, and each hotel's own Google Sheet

The hotel's admin sees a **History** page: one row for each guest stay, one row
a day for menu, team and settings changes, with who did what.

A hotel can also connect its own Google Sheet in **Settings, Google Sheet**.
Every guest who checks out is saved there as one row (dates, room, name, phone,
items, GST, paid, still due). It uses the same `GOOGLE_SERVICE_ACCOUNT_JSON` as
above; `GOOGLE_SHEET_ID` is not needed for it. In the sheet: Share, keep it
"Restricted", add the e-mail shown in Settings as Editor, then paste the link.
A sheet that anyone with the link can open is refused.

**Old records.** Finished stays are deleted from the database 1 month after
check-out (Settings, Old records: 7 days, 1, 3, 6 months or never), with their
orders, bookings, bill, payments and rating. This happens only when the hotel's
own sheet is connected and has the same stay with the same bill at that moment.
Current guests and unpaid bills are never deleted. Hotels must not delete the
sheet: old stays are only there. **History, Monthly sales** and its Excel files
are read from the sheet.

The sheet's second tab, **Work history**, is made by the app and gets every line
of the History page (who did what, and when) within a minute or so. Ratings are
not written to the sheet. The tab with the stays must stay the first one.
History lines are deleted from the database only after they are in that tab:
routine order lines 24 hours after check-out, request lines after 8 days, the
rest with the old records. Without a sheet they stay in the app.

Always on, also without a sheet: order notes are deleted 24 hours after
check-out, finished stays' requests after 8 days, cleaning records after 8
days, and pictures no dish uses after 24 hours. The
clean-up runs every hour (`CLEANUP_MS`).

## 3e. Menu photos from Google Drive

Menu page, **Get photos from Drive**. Name each photo like its dish
(`Paneer Tikka.jpg`), share the folder as "Anyone with the link", paste its
link, check the matches, press Save. The app keeps its own small copy, so Drive
is not needed afterwards. No Google key is needed for this.

## 4. Updating later

Change code on your PC, test with `npm run dev`, then:

```bash
git add -A
git commit -m "Describe the change"
git push
```

Render rebuilds and redeploys automatically (about 3 minutes). Data in the database is kept.

## Free plan vs. a real hotel

The Blueprint uses Render's **free** plans so you can try it at no cost. They have limits:

| | Free | What to use for a real hotel |
|---|---|---|
| Web service | **Sleeps after 15 minutes** with no visitors; the next visitor waits ~1 minute | `starter` (always on) |
| Database (Supabase free) | 500 MB, **paused after 7 days with no visitors**, no backups you can download | Supabase **Pro** (daily backups, never paused) |

To upgrade the web service: change `plan:` in `render.yaml` to `starter` and push, or change the
instance type in the Render dashboard. Check current prices at https://render.com/pricing and
https://supabase.com/pricing.

If Supabase pauses the free database, open the project in the Supabase dashboard and click **Restore**;
nothing is lost.

## Moving to another database

The app works with any PostgreSQL 15 or newer (Supabase, Neon, Render, AWS RDS, your own server).

1. Copy the old data, if you want to keep it (run on your PC; `pg_dump` and `psql` come with PostgreSQL):
   ```bash
   pg_dump --no-owner --no-acl "OLD_DATABASE_URL" > backup.sql
   psql "NEW_DATABASE_URL" < backup.sql
   ```
   Skip this to start fresh: the app recreates the tables, the admin login and sample rooms itself.
2. Render → your service → **Environment** → set `DATABASE_URL` to the new string and
   `DATABASE_SSL` to `true` → **Save**. Render restarts the service.
3. **If you started fresh, print new QR codes.** Each room's QR code is stored in the database,
   so the old printed codes stop working.

## Your own domain (do this BEFORE printing QR codes)

The QR codes contain the website address. If you later move to your own domain
(e.g. `concierge.yourhotel.com`), printed QR codes with the old address still point to Render's address.

1. Render → your service → **Settings → Custom Domains** → add your domain and follow the DNS steps.
2. Render → **Environment** → add `GUEST_APP_URL` = `https://concierge.yourhotel.com` → Save (it redeploys).
3. Now download and print the QR codes.

## If something goes wrong

- **Deploy failed**: open the **Logs** tab; the last red lines say why.
  `SEED_ADMIN_PASSWORD must be set` means you need to add it under **Environment**.
- **Forgot the admin password**: add a second admin from another admin account, or ask for help to reset it.
- **Page loads slowly the first time**: free plan waking up (see above).
