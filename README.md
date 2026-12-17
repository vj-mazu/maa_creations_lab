# Sree Maa Digi Press — Billing & Accounts

Jobs (albums), customer rates by date, invoices, payments, expenses, Excel export, PDF invoices and monthly PDF reports.

The project has two parts:

| Folder | What it is | Runs on |
|---|---|---|
| `backend/`  | API only: database (PostgreSQL + Prisma), login, billing rules, Excel export | shop PC port 3006, or Render |
| `frontend/` | The screens. Every `/api/*` request is forwarded to the backend (`BACKEND_URL`) | shop PC port 3005, or Vercel |

The browser only talks to the frontend, so the login cookie stays on the frontend's address and no CORS setup is needed.

## Daily use on the shop PC
- **`start-app.bat`** — backs up the database, updates tables, builds both parts and starts them.
  Open `http://localhost:3005` (phones on the same Wi-Fi: `http://<PC-IP>:3005`). Keep both windows open.
- **`start-dev.bat`** — development mode with live reload (only when changing code).

## First time only (shop PC)
1. Install Node.js and PostgreSQL; create an empty database `sree_maa_creations`.
2. Copy `backend/.env.example` to `backend/.env`, fill `DATABASE_URL` and a long random `JWT_SECRET`
   (`node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`).
3. Run `start-app.bat`, then in `backend/` run `npm run db:seed` once. It creates only the first login
   `admin@sreemaa.com` / `admin123`. You must choose your own password at first login.
4. In **Users & Activity → Shop details** enter address, phone, GSTIN and GST % for the invoices.

## Online: backend on Render, frontend on Vercel, database on Supabase
1. **Supabase tables + first login** (once, from the PC, in `backend/`, with the Supabase *Session pooler* URL, port 5432):
   `$env:DATABASE_URL="..."; npx prisma db push; npm run db:seed`
2. **Render** → New Web Service from this repo
   - Root Directory: `backend`
   - Build: `npm install && npm run build`
   - Start: `npx next start -p $PORT`
   - Env: `DATABASE_URL` (Supabase Session pooler URL, port 5432, `?schema=public`), `JWT_SECRET`
   - Check: opening the Render URL shows `{"ok":true,"service":"sree-maa-backend"}`.
3. **Vercel** → New Project from this repo
   - Root Directory: `frontend` (framework: Next.js, default build)
   - Env: `BACKEND_URL` = the Render URL (e.g. `https://xxx.onrender.com`, no `/` at the end)
   - `BACKEND_URL` is read at build time: after changing it, redeploy.
4. Open the Vercel URL and log in.

## Backups (shop PC, in `backend/`)
- `npm run backup` (also run by `start-app.bat`) writes `backend/backups/smc-<date>.dump` and keeps the newest 30.
- `setup-first-time.bat` makes Windows take one every day at 9 PM.
- **Google Drive (direct upload):** run `setup-google-drive.bat` once and sign in with the shop Google account.
  Every backup is then uploaded to Google Drive → `SreeMaa Backups`, checked (size + MD5), newest 30 kept.
  The app can only see the files it uploads. Without it: if *Google Drive for desktop* is installed, backups are
  copied into `My Drive\SreeMaa Backups` instead (`BACKUP_COPY_DIR=...` / `off` in `backend/.env`).
- Restore: close the app, in `backend/` run `scripts\restore.bat backups\<file>.dump` (a safety backup is taken first).
- Supabase: use its own backups (Database → Backups).

## Checks
In `backend/`: `node scripts/billing-e2e.mjs` (app running; `BASE_URL` defaults to `http://localhost:3005`)
checks the billing rules end to end. It needs at least one Sheet, Cover Page and Special Sheet item and an admin without a pending password change.
