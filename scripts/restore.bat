@echo off
setlocal
cd /d "%~dp0\.."
if "%~1"=="" (
  echo Usage: scripts\restore.bat backups\smc-2026-12-13_2100.dump
  exit /b 1
)
if not exist "%~1" (
  echo File not found: %~1
  exit /b 1
)
echo.
echo WARNING: this REPLACES all current data with the backup "%~1".
echo Close the app first. Press Ctrl+C to cancel, or
pause
node scripts\backup.mjs
if errorlevel 1 (
  echo Could not take a safety backup first - restore cancelled.
  exit /b 1
)
node -e "const fs=require('fs'),cp=require('child_process');const e=Object.fromEntries(fs.readFileSync('.env','utf8').split(/\r?\n/).filter(l=>l.includes('=')).map(l=>{const i=l.indexOf('=');return[l.slice(0,i).trim(),l.slice(i+1).trim().replace(/^\"|\"$/g,'')]}));const u=new URL(e.DATABASE_URL);let bin='pg_restore';const b='C:/Program Files/PostgreSQL';if(fs.existsSync(b)){for(const v of fs.readdirSync(b).sort((a,c)=>c-a)){const p=b+'/'+v+'/bin/pg_restore.exe';if(fs.existsSync(p)){bin=p;break}}}const r=cp.spawnSync(bin,['-h',u.hostname,'-p',u.port||'5432','-U',decodeURIComponent(u.username),'-d',decodeURIComponent(u.pathname.slice(1)),'--clean','--if-exists','--no-owner',process.argv[1]],{env:{...process.env,PGPASSWORD:decodeURIComponent(u.password)},stdio:'inherit'});process.exit(r.status??1)" "%~1"
if errorlevel 1 (
  echo Restore finished with errors - check the messages above.
  exit /b 1
)
echo Restore complete. Start the app again with start-app.bat
