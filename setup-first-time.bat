@echo off
rem First-time setup on a new PC: double-click this file once. Afterwards use start-app.bat daily.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-first-time.ps1"
pause
