@echo off
rem Slower "development" mode with live reload - only for changing the code.
cd /d "%~dp0"
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3005 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
call npx prisma generate
call npx prisma db push --skip-generate
start "" "http://localhost:3005"
call npm run dev
pause
