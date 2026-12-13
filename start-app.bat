@echo off
setlocal
cd /d "%~dp0"

echo ==================================================
echo   Sree Maa Digi Press - Setup ^& Start Script
echo ==================================================
echo.

if not exist "node_modules" (
  echo [1/7] Installing npm dependencies...
  call npm install
  if errorlevel 1 (
    echo ERROR: npm install failed.
    pause
    exit /b 1
  )
) else (
  echo [1/7] Dependencies already installed.
)

echo [2/7] Stopping any old copy of the app on port 3005...
rem An old server keeps the Prisma engine file locked, which makes "prisma generate" fail with EPERM.
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3005 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $_.OwningProcess); if ($p) { Stop-Process -Id $p.ParentProcessId -Force -ErrorAction SilentlyContinue }; Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
timeout /t 2 /nobreak >nul

echo [3/7] Backing up the database...
call node scripts\backup.mjs
if errorlevel 1 (
  echo WARNING: backup failed ^(see message above^). Continuing anyway.
)

echo [4/7] Generating Prisma Client...
call npx prisma generate
if errorlevel 1 (
  echo.
  echo Prisma generate failed. Retrying once after closing node processes of this project...
  timeout /t 3 /nobreak >nul
  call npx prisma generate
  if errorlevel 1 (
    echo.
    echo ERROR: prisma generate failed. Close any other terminal running this app, then run this script again.
    pause
    exit /b 1
  )
)

echo [5/7] Creating / updating database tables...
call npx prisma db push --skip-generate
if errorlevel 1 (
  echo.
  echo ERROR: Could not update the PostgreSQL tables.
  echo Check that PostgreSQL is running and DATABASE_URL in ".env" is correct.
  pause
  exit /b 1
)

echo [6/7] Building the fast production version (about a minute)...
call npm run build
if errorlevel 1 (
  echo.
  echo ERROR: build failed. Run start-dev.bat instead, and send the messages above to your developer.
  pause
  exit /b 1
)

echo [7/7] Starting Sree Maa Digi Press at http://localhost:3005 ...
echo        On a phone (same Wi-Fi) open:  http://YOUR-PC-IP:3005   (run "ipconfig" to see the IP)
start "" "http://localhost:3005"
call npm run start

pause
