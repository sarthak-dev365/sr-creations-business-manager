# Running SR Creations on Vercel + Supabase

This is the hosted version. The app is the same code as the local build; the
difference is that the database lives in Supabase (Postgres) and uploaded files
live in Supabase Storage, so nothing depends on a disk that a serverless
function does not have.

The local build still works exactly as before (SQLite file + files on disk) and
is what the setup guide in `README.md` walks through.

---

## What you need before you start

| Thing | Where it comes from |
| --- | --- |
| A Supabase project | supabase.com, free plan is enough to start |
| The database connection string | Supabase: Project settings > Database > Connection string > **Session pooler** |
| The service role key | Supabase: Project settings > API > `service_role` (secret, server only) |
| A storage bucket | Supabase: Storage > New bucket, name `srcreations`, **Private** |
| A Vercel account and a project | vercel.com, import this folder |
| An admin email and password | You choose them; the app creates the owner account from them on first boot |

Never put the service role key in the browser, in a git repository, or in a
screenshot. It goes in Vercel's environment variables only.

---

## 1. Supabase project (5 minutes)

1. Create the project. Note the region; pick the one closest to India.
2. **Database > Connection string > Session pooler.** Copy the URI. It looks
   like `postgresql://postgres.abcdefgh:PASSWORD@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`.
   Replace `[YOUR-PASSWORD]` with the database password you set at creation.
3. **Storage > New bucket**: name `srcreations`, keep it **Private**. No
   policies are needed: the app talks to Storage with the service role key from
   the server, and clients only ever receive short-lived signed links.
4. **Project settings > API**: copy the `service_role` key and the project URL.

You do not need to create any tables. The app creates the whole schema itself
on first boot (see `lib/schema.pg.sql`), and it is safe to run repeatedly.

## 2. Vercel project (5 minutes)

1. Import the folder into Vercel. Framework preset: **Other**. No build command
   is needed; `vercel.json` routes every request to `api/index.js`.
2. Add these environment variables (Production and Preview):

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | the Supabase Session pooler URI from step 1 |
| `SUPABASE_URL` | `https://<project>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | the `service_role` key |
| `SUPABASE_STORAGE_BUCKET` | `srcreations` |
| `SRC_ADMIN_NAME` | the owner's name |
| `SRC_ADMIN_EMAIL` | the owner's login email |
| `SRC_ADMIN_PASSWORD` | a password of at least 10 characters with a letter and a number |
| `SRC_SETUP_DISABLED` | `true` (closes the public setup form) |
| `TZ` | `Asia/Kolkata` |
| `NODE_ENV` | `production` |

Leave the `RESERVEPAY_*` values out until the merchant account and API docs
arrive; the app shows the gateway as "Not connected" and clients pay by UPI QR.

3. Deploy. The first request creates the schema and the owner account.

## 3. Check it works

1. Open `https://<your-app>.vercel.app/login` and sign in with the owner email
   and password you set.
2. Admin > Settings: the company name should read `SR Creations`, and the UPI QR
   should show your original image with the UPI ID `sarthakraj34@fam`.
3. Add a test client and order, upload a reference file, then open the order's
   payment link in a private window. The file should upload (a progress-free
   jump back to the order page) and download again from the order page.
4. Delete the test records before using it for real.

## How the pieces fit

- **Database.** `lib/sql.js` picks Postgres when `DATABASE_URL` is set and
  SQLite otherwise. Queries are written once; the driver translates `?`
  placeholders to `$1..$n` and `LIKE` to `ILIKE` for Postgres.
- **Sessions.** The cookie holds an opaque random token; only its SHA-256 hash
  is stored in `sessions`. Sessions therefore survive deploys and work across
  several function instances. No session secret is needed.
- **Uploads.** The browser asks `POST /admin/uploads/sign` for a one-time
  upload URL, uploads straight to Supabase Storage, then posts the storage key
  back. Downloads redirect to a signed URL valid for five minutes. Nothing
  large passes through the function, which keeps uploads inside Vercel's
  request-size limit.
- **PDFs.** Invoices, receipts and reports are generated in memory with pdf-lib
  and returned as a download; no temporary files.
- **Backups.** Supabase takes daily backups on paid plans. The owner's
  "Download database backup" button explains this on the hosted build instead of
  handing over a file it cannot produce.

## Known limits on this setup

- A Vercel function gets 30 seconds by default here (`vercel.json`). Large
  report PDFs are still fast, but a very large export is the first thing that
  would need more.
- Login throttling is in memory per instance, so it is a speed bump rather than
  a hard lockout on a multi-instance deployment.
- The app has no email sending. A forgotten owner password is reset from the
  Vercel/Supabase side, not by email.
- ReservePay cannot be switched on until credentials and API documentation
  exist. The webhook route already rejects unsigned calls.

## Resetting the hosted data

Drop and recreate the tables by running `lib/schema.pg.sql` against an empty
database, or delete the rows you want gone in the Supabase table editor. Delete
the bucket's objects to clear uploads. There is no seed script for demo data on
the hosted build; the local build has one through its test script.
