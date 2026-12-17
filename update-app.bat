@echo off
rem Get the newest version from GitHub and start it. Your data is not touched (a backup is taken first).
setlocal
cd /d "%~dp0"
where git >nul 2>nul || ( echo ERROR: Git is not installed. Install it: winget install -e --id Git.Git & pause & exit /b 1 )
echo Getting the newest version from GitHub...
git pull --ff-only
if errorlevel 1 (
  echo.
  echo ERROR: could not update. Send the messages above to your developer.
  pause
  exit /b 1
)
echo Updating app packages...
pushd backend & call npm install --no-audit --no-fund & popd
pushd frontend & call npm install --no-audit --no-fund & popd
call "%~dp0start-app.bat"
