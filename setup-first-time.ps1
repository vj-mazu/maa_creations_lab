# =====================================================================
#  Sree Maa Digi Press - FIRST-TIME setup on a new Windows PC.
#  Run "setup-first-time.bat" (double-click). Safe to run again:
#  it never deletes data and never changes an existing backend\.env.
#
#  Needs (install first if missing):
#    - PostgreSQL 16 (https://www.postgresql.org/download/windows/) - remember the password you set
#    - Node.js LTS is installed automatically if missing (via winget)
# =====================================================================
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$backend = Join-Path $root "backend"
$frontend = Join-Path $root "frontend"
$dbName = if ($env:SMC_DB_NAME) { $env:SMC_DB_NAME } else { "sree_maa_creations" }
$test = [bool]$env:SMC_TEST            # used only by the developer's test run
$tag = if ($test) { " (TEST)" } else { "" }

function Write-Step($t) { Write-Host ""; Write-Host "==> $t" -ForegroundColor Cyan }
function Stop-Setup($t) { Write-Host ""; Write-Host "ERROR: $t" -ForegroundColor Red; exit 1 }
function Update-PathFromRegistry {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}
function Invoke-Npm([string]$dir, [string[]]$npmArgs) {
  Push-Location $dir
  try { & npm.cmd @npmArgs; if ($LASTEXITCODE -ne 0) { Stop-Setup "npm $($npmArgs -join ' ') failed in $dir" } }
  finally { Pop-Location }
}

Write-Host "=================================================="
Write-Host "  Sree Maa Digi Press - first-time setup$tag"
Write-Host "=================================================="

# ---------------------------------------------------------------- 1. Node.js
Write-Step "1/8 Node.js"
$nodeOk = $false
if (Get-Command node -ErrorAction SilentlyContinue) {
  $major = [int](& node -p "process.versions.node.split('.')[0]")
  $nodeOk = $major -ge 20
}
if (-not $nodeOk) {
  Write-Host "Installing Node.js 24 (a window may ask for permission)..."
  & winget install -e --id OpenJS.NodeJS.24 --accept-package-agreements --accept-source-agreements
  Update-PathFromRegistry
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Stop-Setup "Node.js could not be installed. Install it from https://nodejs.org (LTS), then run this again."
  }
}
Write-Host ("Node.js " + (& node -v))

# ---------------------------------------------------------------- 2. PostgreSQL
Write-Step "2/8 PostgreSQL"
function Find-PgBin {
  if (-not (Test-Path "C:\Program Files\PostgreSQL")) { return $null }
  Get-ChildItem "C:\Program Files\PostgreSQL" -Directory |
    Sort-Object { [int]($_.Name -replace '\D', '0') } -Descending |
    ForEach-Object { Join-Path $_.FullName "bin" } |
    Where-Object { Test-Path (Join-Path $_ "psql.exe") } | Select-Object -First 1
}
$pgBin = Find-PgBin
if (-not $pgBin) {
  Write-Host "PostgreSQL is not installed. Opening the PostgreSQL 16 installer..." -ForegroundColor Yellow
  Write-Host "In the installer: keep port 5432, choose a password and WRITE IT DOWN. Untick Stack Builder at the end."
  & winget install -e --id PostgreSQL.PostgreSQL.16 -i --accept-package-agreements --accept-source-agreements
  $pgBin = Find-PgBin
  if (-not $pgBin) {
    Start-Process "https://www.postgresql.org/download/windows/"
    Stop-Setup "PostgreSQL is not installed. Install PostgreSQL 16 (keep port 5432, remember the password), then run this again."
  }
}
$psql = Join-Path $pgBin "psql.exe"
Write-Host "Found $pgBin"

# ---------------------------------------------------------------- 3. database + .env
Write-Step "3/8 Database"
$envFile = Join-Path $backend ".env"
if (Test-Path $envFile) {
  Write-Host "backend\.env already exists - keeping it (same database and login secret)."
} else {
  $plain = $env:SMC_PG_PASSWORD
  for ($try = 1; $try -le 3; $try++) {
    if (-not $plain) {
      $sec = Read-Host "Enter the PostgreSQL password (the one chosen when PostgreSQL was installed)" -AsSecureString
      $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
    }
    $env:PGPASSWORD = $plain
    & $psql -h localhost -U postgres -d postgres -tAc "select 1" *> $null
    if ($LASTEXITCODE -eq 0) { break }
    Write-Host "That password did not work. Try again." -ForegroundColor Yellow
    $plain = $null
    if ($try -eq 3) { Stop-Setup "Could not log in to PostgreSQL as 'postgres'." }
  }
  $exists = (& $psql -h localhost -U postgres -d postgres -tAc "select 1 from pg_database where datname='$dbName'")
  if ("$exists".Trim() -ne "1") {
    & $psql -h localhost -U postgres -d postgres -c "CREATE DATABASE $dbName" | Out-Null
    if ($LASTEXITCODE -ne 0) { Stop-Setup "Could not create the database $dbName." }
    Write-Host "Created database $dbName"
  } else {
    Write-Host "Database $dbName already exists - keeping its data."
  }
  $bytes = New-Object byte[] 48
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $jwt = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
  $pw = [Uri]::EscapeDataString($plain)
  $content = "DATABASE_URL=`"postgresql://postgres:$pw@localhost:5432/$dbName`?schema=public`"`r`nJWT_SECRET=`"$jwt`"`r`n"
  [IO.File]::WriteAllText($envFile, $content, (New-Object Text.UTF8Encoding($false)))   # no BOM
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  Write-Host "Saved backend\.env (password and login secret are only in that file)."
}

# ---------------------------------------------------------------- 4. packages
Write-Step "4/8 Installing app packages (a few minutes the first time)"
Invoke-Npm $backend @("install", "--no-audit", "--no-fund")
Invoke-Npm $frontend @("install", "--no-audit", "--no-fund")

# ---------------------------------------------------------------- 5. tables + first login
Write-Step "5/8 Tables and first login"
Push-Location $backend
try {
  & npx.cmd prisma db push --skip-generate
  if ($LASTEXITCODE -ne 0) { Stop-Setup "Could not create the tables. Check PostgreSQL is running." }
  & npm.cmd run db:seed
  if ($LASTEXITCODE -ne 0) { Stop-Setup "Could not create the first login." }
} finally { Pop-Location }

# ---------------------------------------------------------------- 6. phones on Wi-Fi
Write-Step "6/8 Allow phones on the shop Wi-Fi (port 3005)"
if ($test) {
  Write-Host "(test run: firewall skipped)"
} else {
  $rule = "Sree Maa Digi Press 3005"
  & netsh advfirewall firewall show rule name="$rule" *> $null
  if ($LASTEXITCODE -ne 0) {
    try {
      Start-Process netsh -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList "advfirewall firewall add rule name=`"$rule`" dir=in action=allow protocol=TCP localport=3005 profile=private"
      Write-Host "Firewall rule added (only for private/home networks)."
    } catch { Write-Host "Skipped (permission not given). Phones may not connect until port 3005 is allowed." -ForegroundColor Yellow }
  } else { Write-Host "Firewall rule already there." }
}

# ---------------------------------------------------------------- 7. daily backup
Write-Step "7/8 Daily backup at 9:00 PM"
$task = "SreeMaaDailyBackup$($tag -replace '\W','')"
$runner = Join-Path $backend "scripts\daily-backup.bat"
try {
  $action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument ("/c `"" + $runner + "`"")
  $trigger = New-ScheduledTaskTrigger -Daily -At "21:00"
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Force | Out-Null
  Write-Host "Scheduled task '$task' created (backups go to backend\backups)."
} catch {
  Write-Host "Could not create the daily backup task: $($_.Exception.Message)" -ForegroundColor Yellow
}

# ---------------------------------------------------------------- 8. shortcut
Write-Step "8/8 Desktop shortcut"
$desk = [Environment]::GetFolderPath("Desktop")
$lnk = Join-Path $desk "Sree Maa Billing$tag.lnk"
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut($lnk)
$s.TargetPath = Join-Path $root "start-app.bat"
$s.WorkingDirectory = $root
$iconFile = Join-Path $frontend "src\app\favicon.ico"
if (Test-Path $iconFile) { $s.IconLocation = $iconFile }
$s.Save()
Write-Host "Shortcut: $lnk"

Write-Host ""
Write-Host "==================================================" -ForegroundColor Green
Write-Host "  SETUP DONE." -ForegroundColor Green
Write-Host "  Daily: double-click 'Sree Maa Billing' on the desktop (or start-app.bat)."
Write-Host "  Open:  http://localhost:3005   Phones on Wi-Fi: http://<this-PC-IP>:3005"
Write-Host "  First login: admin@sreemaa.com / admin123 (you must set a new password)"
Write-Host "==================================================" -ForegroundColor Green
if (-not $test -and -not $env:SMC_NO_START) {
  Write-Host "Starting the app now..."
  & cmd /c (Join-Path $root "start-app.bat")
}
