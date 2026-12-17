@echo off
setlocal
cd /d "%~dp0"

echo ==================================================
echo   Sree Maa Digi Press - Setup ^& Start Script
echo   backend  (database, login, billing): port 3006
echo   frontend (the screens you open):     port 3005
echo ==================================================
echo.

echo [1/8] Installing npm dependencies (first time only)...
if not exist "backend\node_modules" (
  pushd backend & call npm install & popd
  if not exist "backend\node_modules" ( echo ERROR: npm install failed in backend. & pause & exit /b 1 )
)
if not exist "frontend\node_modules" (
  pushd frontend & call npm install & popd
  if not exist "frontend\node_modules" ( echo ERROR: npm install failed in frontend. & pause & exit /b 1 )
)

echo [2/8] Stopping any old copy of the app on ports 3005 and 3006...
rem An old server keeps the Prisma engine file locked, which makes "prisma generate" fail with EPERM.
powershell -NoProfile -Command "foreach ($port in 3005,3006) { Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $_.OwningProcess); if ($p) { Stop-Process -Id $p.ParentProcessId -Force -ErrorAction SilentlyContinue }; Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } }"
timeout /t 2 /nobreak >nul

cd /d "%~dp0backend"

echo [3/8] Backing up the database...
call node scripts\backup.mjs
if errorlevel 1 (
  echo WARNING: backup failed ^(see message above^). Continuing anyway.
)

echo [4/8] Generating Prisma Client...
call npx prisma generate
if errorlevel 1 (
  echo.
  echo Prisma generate failed. Retrying once...
  timeout /t 3 /nobreak >nul
  call npx prisma generate
  if errorlevel 1 (
    echo.
    echo ERROR: prisma generate failed. Close any other terminal running this app, then run this script again.
    pause
    exit /b 1
  )
)

echo [5/8] Creating / updating database tables...
call npx prisma db push --skip-generate
if errorlevel 1 (
  echo.
  echo ERROR: Could not update the PostgreSQL tables.
  echo Check that PostgreSQL is running and DATABASE_URL in "backend\.env" is correct.
  pause
  exit /b 1
)

rem Build only when the code changed since the last build (daily start stays fast).
set "HEAD="
for /f %%H in ('git -C "%~dp0." rev-parse HEAD 2^>nul') do set "HEAD=%%H"
set "STAMP="
if exist "%~dp0.build-stamp" set /p STAMP=<"%~dp0.build-stamp"
set "NEEDBUILD=1"
if defined HEAD if "%HEAD%"=="%STAMP%" if exist "%~dp0backend\.next\BUILD_ID" if exist "%~dp0frontend\.next\BUILD_ID" set "NEEDBUILD=0"
for /f %%D in ('git -C "%~dp0." status --porcelain --untracked-files=no 2^>nul') do set "NEEDBUILD=1"
if "%NEEDBUILD%"=="0" (
  echo [6/8] Backend already built for this version - skipping.
  echo [7/8] Frontend already built for this version - skipping.
  cd /d "%~dp0frontend"
  goto :start
)

echo [6/8] Building the backend...
call npm run build
if errorlevel 1 (
  echo.
  echo ERROR: backend build failed. Send the messages above to your developer.
  pause
  exit /b 1
)

echo [7/8] Building the frontend (about a minute)...
cd /d "%~dp0frontend"
set BACKEND_URL=http://localhost:3006
call npm run build
if errorlevel 1 (
  echo.
  echo ERROR: frontend build failed. Send the messages above to your developer.
  pause
  exit /b 1
)
if defined HEAD (>"%~dp0.build-stamp" echo %HEAD%)

:start
echo [8/8] Starting Sree Maa Digi Press at http://localhost:3005 ...
echo        On a phone (same Wi-Fi) open:  http://YOUR-PC-IP:3005   (run "ipconfig" to see the IP)
echo        Keep BOTH windows open (this one and "Sree Maa backend").
start "Sree Maa backend" /min /d "%~dp0backend" cmd /k npm run start
timeout /t 3 /nobreak >nul
start "" "http://localhost:3005"
call npm run start

pause
