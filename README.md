# Sree Maa Digi Press — Billing & Accounts

Jobs (albums), customer rates by date, invoices, payments, expenses, Excel export and PDF invoices.
Next.js + PostgreSQL + Prisma. Runs on the shop PC; phones on the same Wi-Fi open `http://<PC-IP>:3005`.

## Daily use
- **`start-app.bat`** — backs up the database, updates tables, builds the fast production version and starts it on port 3005.
- **`start-dev.bat`** — slower development mode (only when changing code).

## First time only
1. Install Node.js and PostgreSQL; create an empty database `sree_maa_creations`.
2. Copy `.env.example` to `.env`, fill `DATABASE_URL` and a long random `JWT_SECRET`
   (`node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`). The app refuses to start without a strong secret.
3. Run `start-app.bat`, then `npm run db:seed` once. It creates only the first login `admin@sreemaa.com` / `admin123`
   (no customers or items). You must choose your own password at first login.
4. In **Users & Activity → Shop details** enter address, phone, GSTIN and GST % for the invoices.

## Backups
- `npm run backup` (also run automatically by `start-app.bat`) writes `backups/smc-<date>.dump` and keeps the newest 30.
- `scripts\schedule-backup.bat` makes Windows take one every day at 9 PM.
- Restore: close the app, run `scripts\restore.bat backups\<file>.dump` (a safety backup is taken first).
- Copy the `backups` folder to a pen drive / cloud now and then — a backup on the same PC does not survive a dead disk.

## Checks
`node scripts/billing-e2e.mjs` (server running) checks the billing rules end to end. It needs at least one Sheet, Cover Page and Special Sheet item and a logged-in-capable admin without a pending password change.
