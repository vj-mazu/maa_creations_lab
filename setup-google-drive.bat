@echo off
rem Connect Google Drive once: every backup is then uploaded there automatically.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-google-drive.ps1"
pause
