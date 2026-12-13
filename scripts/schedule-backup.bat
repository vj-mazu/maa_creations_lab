@echo off
rem Creates a Windows scheduled task that backs up the database every day at 9:00 PM
rem (it runs even if you forgot to start the app, as long as the PC is on and PostgreSQL is running).
cd /d "%~dp0\.."
for /f "delims=" %%N in ('where node') do set NODE=%%N & goto :got
:got
schtasks /Create /F /SC DAILY /ST 21:00 /TN "SreeMaaDailyBackup" /TR "cmd /c cd /d \"%CD%\" && \"%NODE%\" scripts\backup.mjs >> backups\backup-log.txt 2>&1"
if errorlevel 1 (
  echo Could not create the scheduled task. Try running this file as Administrator.
  pause
  exit /b 1
)
echo Done. A backup will be taken every day at 9:00 PM into the "backups" folder.
pause
