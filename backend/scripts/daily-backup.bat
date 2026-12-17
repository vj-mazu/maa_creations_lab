@echo off
rem Daily backup (run by the Windows scheduled task made by setup-first-time.bat).
cd /d "%~dp0.."
if not exist backups mkdir backups
node scripts\backup.mjs >> backups\backup-log.txt 2>&1
