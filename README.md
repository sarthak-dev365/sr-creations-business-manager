# SR Creations Business Manager

A private business app for SR Creations, a presentation design studio: clients and
lead sources, PPT orders, PDF invoices and receipts, payments and refunds, expenses
and accounting reports, a secure payment page for every client, and role-based
staff accounts. It deploys to Vercel with a Supabase database and file storage
(see `VERCEL.md`), and it also runs on one laptop with a local SQLite file and no
hosting at all.

Everything runs on your own computer. There is no monthly fee, no account to
create, and your data never leaves your machine unless you host it somewhere.

This guide assumes you have never run a web app before. Follow it top to bottom.

---

## 1. What you need

1. **A computer** running Windows 10/11, macOS, or Linux.
2. **Node.js version 22.5 or newer** (free). This is the engine the app runs on.
   - Go to https://nodejs.org and download the **LTS** installer for your system.
   - Run the installer and click Next until it finishes.
   - To check it worked, open Terminal (macOS/Linux) or Command Prompt (Windows)
     and type:
     ```
     node --version
     ```
     You should see something like `v22.20.0`. If you see `v20` or lower, install
     the newer version from nodejs.org.

You do **not** need to install anything else. The app's few libraries are already
included in the `node_modules` folder inside the zip.

---

## 2. Install and start the app

1. Unzip `sr-creations-business-manager.zip`. You get a folder called
   `sr-creations-business-manager`.
2. Put it somewhere permanent, for example:
   - Windows: `C:\SR-Creations\`
   - macOS: `Documents/SR-Creations/`
3. Open Terminal (macOS) or Command Prompt (Windows) **inside that folder**.
   - Windows: open the folder in File Explorer, click the address bar, type
     `cmd` and press Enter.
   - macOS: right-click the folder, choose *Services > New Terminal at Folder*.
4. Start the app:
   ```
   npm start
   ```
   (If you prefer, `node server.js` does exactly the same thing.)
5. You will see this in the terminal:
   ```
   SR Creations Business Manager
   running at http://localhost:3000
   ```
6. Open your browser and go to **http://localhost:3000**

Keep that terminal window open while you use the app. Closing it stops the app.
To stop it on purpose, press `Ctrl + C` in the terminal.

### Opening it on your phone (same Wi-Fi)

The app listens on your whole network. In the terminal you will see the address
`http://localhost:3000`; replace `localhost` with your computer's local IP
(for example `http://192.168.1.5:3000`) and open that on your phone. On Android
you can then use the browser menu and choose **Add to Home screen** to install it
like an app.

---

## 3. First-time setup (one minute)

The first time you open the app it asks you to create the **owner account**.

- Your name, login email and a password (at least 10 characters, with a letter
  and a number).
- Business details: company name, phone, email, address, GSTIN. These print on
  invoices and receipts. You can change them later in **Settings**.

There is no public sign-up, and nobody can reach the admin area without signing
in. Only the owner can add team members, change payment settings or download
backups.

---

## 4. Where your data lives

Everything is stored in one folder inside the app:

```
data/
  srcreations.db        <- all clients, orders, invoices, payments, expenses, logs
  uploads/              <- reference files, final PPT files, expense bills
```

To back up, either copy that whole `data` folder somewhere safe, or click
**Settings > Download database backup**. Do this regularly; it is your only copy.

---

## 5. Reset or start fresh

**To wipe everything and start over** (careful, this deletes all records):

1. Stop the app (`Ctrl + C` in the terminal).
2. Delete the `data` folder inside the app folder.
3. Run `npm start` again.
4. Open http://localhost:3000 and the first-time setup appears again.

**To start with demo data** (one client, one order, one payment, one expense) so
you can click around before entering real data:

1. Start the app and complete the first-time setup.
2. In a second terminal window, in the same folder, run:
   ```
   node scripts/smoke.mjs
   ```
   This runs the same checks the app was tested with. It creates a client called
   *Meera Kapoor*, an order, an invoice, payments, a receipt and an expense, and
   prints PASS/FAIL for each step.

---

## 6. Test script: check every flow yourself

Sign in, then work down this list. Each step says what you should see.
Use your own names and amounts, not the ones below.

| # | Do this | You should see |
|---|---------|----------------|
| 1 | **Admin login.** Sign out (arrow bottom-left), then sign in with your email and password. Try a wrong password once. | Wrong password gives a red message and does not let you in. The correct one lands on the dashboard. |
| 2 | **Create a client.** Clients > New client. Fill name, mobile, email, address, pick a Lead source. Save. | A client page opens with an automatic ID like `SRC-CL-0001`, the lead source you picked, and zero orders. |
| 3 | **Create a PPT order.** Orders > New order. Choose the client, give a title, slides, package, delivery date, service amount `10000`, discount `0`, GST `18`, and an advance of `2000` with a reference. Save. | The order page shows `SRC-ORD-2026-0001`, total ₹11,800.00 (10,000 + 18% GST), paid ₹2,000.00, balance ₹9,800.00, and a receipt number in the green message. |
| 4 | **Generate the invoice.** On the order page, click **Download PDF** in the Invoice box. | A PDF opens or downloads, with SR Creations branding, invoice number, date, client details, order ID, quantity, rate, discount, GST, total, paid, balance and payment status. The QR is printed on it. |
| 5 | **Payment link.** On the order page, copy the link in "Client payment link" and open it in a private/incognito window. | A branded client page with the amount due, order ID, invoice number, total, paid, remaining and payment status. No admin menu anywhere. |
| 6 | **Original QR.** On that client page, look at the QR and click **Download QR code**. | The QR looks exactly like the image you sent. The downloaded file is byte-identical (same file, never redrawn). If the QR decoded cleanly, the UPI ID is shown with a Copy button; if it ever fails to decode, only the QR shows. |
| 7 | **Payment verification.** In the admin panel go to Payments > Record payment. Choose the order, amount `9800`, method UPI, status Successful, and the real UTR from your bank app. Save. | The order page now shows balance ₹0.00 and status *Payment Received*. The dashboard's Total revenue and Today's revenue go up by ₹9,800.00. |
| 8 | **Automatic receipt.** Open the payment row's **Receipt** link. | A PDF receipt with receipt number, client, order ID, invoice number, amount, date, method, transaction reference and status. |
| 9 | **Client payment history.** Clients > your client. | The payment appears with its date, order, method, reference and amount; totals show invoiced, paid and pending. |
| 10 | **Dashboard revenue.** Dashboard. | Total revenue, pending payments, expenses, net profit, client count, order counts, today's and this month's revenue, recent payments and the chart all match the records you just created. |
| 11 | **Expenses.** Expenses > Add an expense. Category, description, amount, date, method, reference, and attach a bill photo or PDF. Save. | The expense appears in the list and in the Daily/Monthly/Yearly tabs, the category totals update, and the **Doc** link opens your uploaded bill. |
| 12 | **Reports.** Accounting > Reports & exports. Pick a date range, then download Income, Expenses, Profit and loss. | Each opens as CSV (in Excel) or PDF with the right figures. Accounting > Transaction ledger lists every payment and expense; Activity log shows who did what and when. |
| 13 | **Client access rules.** In a private window, try opening `/admin` or `/admin/clients` directly. Then open one client's link and try to change the last part of the URL to another order's token. | `/admin` sends you to the sign-in page. A link only ever shows its own order; another order's receipt or file is refused. |
| 14 | **PPT file delivery.** On the order, upload a file under "Final PPT file". Open the client link. Then set the status to **Delivered** and reload the client link. | Before delivery the client link says the file will appear after delivery. After setting Delivered, the client sees a Download button for that file, and only that client's link has it. |
| 15 | **Mobile.** Open the app on your phone (see section 2) or narrow your browser window. | The menu collapses into a ☰ button, cards stack in one column, tables scroll sideways, and every form is usable with a thumb. |

Extra things worth trying:

- **Revoke a payment link** on the order page: the old link stops working at once
  (it shows "no longer active"). **Reissue** gives you a fresh link.
- **Failed payment:** record a payment with status *Failed*. It is kept in the
  record, marked failed, and does not add to revenue.
- **Refund:** on a payment row click **Refund**. A refund receipt is created and
  the balance reopens.
- **Team:** Settings > Team (owner only). Add an employee and tick only some
  modules. Sign in as them: they can open those modules and nothing else.
- **Lead source report:** Accounting > Lead sources shows which channel brings
  clients, orders and money.

---

## 7. What is not switched on yet

These need something only you can supply. Nothing pretends to work.

1. **ReservePay online checkout.** The app is wired for it through environment
   variables, but no endpoint, field name or signing scheme was invented. Until
   the merchant account and API documentation arrive, the payment page says so
   plainly and only the QR/UPI option is offered. To connect it later:
   - Copy `.env.example` to `.env` for the payment gateway, or `.env.production.example` for a hosted install (database, storage, port, owner account, setup lock). `VERCEL.md` covers the hosted route end to end.
   - Fill `RESERVEPAY_BASE_URL`, `RESERVEPAY_CHECKOUT_PATH`, `RESERVEPAY_MERCHANT_ID`,
     `RESERVEPAY_API_KEY`, `RESERVEPAY_API_SECRET`, `RESERVEPAY_WEBHOOK_SECRET`
     exactly as they appear in your ReservePay dashboard and documentation.
   - Keep `RESERVEPAY_SANDBOX=true` for testing. Only set it to `false` when you
     have tested a real payment and decided to go live.
   - Register the webhook URL shown on the Settings page with ReservePay.
   - Restart the app. Settings then shows "Configured, test mode".
   A payment is only ever marked paid when a webhook arrives with a valid
   signature and matches an order; clients clicking a button or uploading a
   screenshot can only send you a note, never mark money as received.
2. **A public web address.** Right now the app runs on your own computer
   (`localhost`). To give clients a link that works anywhere you need to host it
   (a small server, or a service like Railway/Render). That step needs your
   decision and is not done for you.

---

## 8. What is in the folder

```
server.js              the web server (routing, sessions, static files)
lib/                   database, auth, PDFs, QR reading, payments, permissions
routes/                the pages: admin, orders, billing, reports, settings, public portal
public/static/         stylesheet, small scripts, app icons
public/qr/             your original UPI QR (never modified)
scripts/smoke.mjs      the end-to-end check (56 checks)
scripts/shots.mjs      screenshot tool used for the preview (needs puppeteer-core)
data/                  your database and uploads (created on first run)
.env.example           local settings: port, payment gateway
.env.production.example  hosted settings: database, storage, port, owner account, setup lock
VERCEL.md              running it on Vercel with Supabase (database + file storage)
api/index.js           Vercel entry point (same request handler as the local server)
vercel.json            Vercel routing and function settings
lib/schema.sqlite.sql  database schema for the local build
lib/schema.pg.sql      the same schema for Postgres/Supabase
scripts/backup.mjs     nightly copy of the database + uploads, with retention
scripts/reset-password.mjs  reset an admin password from the server console
```

---

## 9. If something goes wrong

- **"Node.js is too old" / `node:sqlite` error**: install Node 22.5 or newer.
- **Port 3000 already in use**: start with another port:
  `PORT=3100 npm start` (macOS/Linux) or `set PORT=3100 && npm start` (Windows),
  then open http://localhost:3100
- **Forgot the password**: stop the app, delete `data/srcreations.db` and start
  again to run first-time setup. This deletes all records, so only do it if you
  have a backup or a fresh installation.
- **Restore a backup**: stop the app, replace `data/srcreations.db` with your
  backup file, start the app again.
