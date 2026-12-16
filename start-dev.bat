@echo off
rem Slower "development" mode with live reload - only for changing the code.
cd /d "%~dp0"
powershell -NoProfile -Command "foreach ($port in 3005,3006) { Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } }"
cd /d "%~dp0backend"
call npx prisma generate
call npx prisma db push --skip-generate
start "Sree Maa backend (dev)" /d "%~dp0backend" cmd /k npm run dev
cd /d "%~dp0frontend"
set BACKEND_URL=http://localhost:3006
start "" "http://localhost:3005"
call npm run dev
pause
