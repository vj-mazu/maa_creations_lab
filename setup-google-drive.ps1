# =====================================================================
#  Sree Maa Digi Press - send every backup straight to Google Drive.
#  Run "setup-google-drive.bat" once (needs internet). A browser opens:
#  sign in with the shop's Google account and click Allow.
#  Afterwards every backup (daily 9 PM + each app start) is uploaded to
#  Google Drive -> "SreeMaa Backups" and checked (size + MD5); newest 30 kept.
#  The app can only see the files it uploads itself (not the rest of the Drive).
# =====================================================================
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$backend = Join-Path $root "backend"
$envFile = Join-Path $backend ".env"
$remoteName = "gdrive"
$remote = "${remoteName}:SreeMaa Backups"

function Write-Step($t) { Write-Host ""; Write-Host "==> $t" -ForegroundColor Cyan }
function Stop-Setup($t) { Write-Host ""; Write-Host "ERROR: $t" -ForegroundColor Red; exit 1 }
# rclone prints notices on the error stream; Windows PowerShell 5.1 would treat them as errors.
# Run it with errors allowed and judge success only by its exit code.
function Invoke-Rclone([string[]]$rcArgs, [switch]$Quiet, [switch]$Live) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try {
    if ($Live) { & $script:rc @rcArgs | Out-Host; return $LASTEXITCODE }   # shows the sign-in link as it happens
    $script:rcOut = @(& $script:rc @rcArgs 2>&1 | ForEach-Object { "$_" })
    if (-not $Quiet) { $script:rcOut | Where-Object { $_ -notmatch "shared Google Drive client_id|making-your-own-client-id" } | ForEach-Object { Write-Host $_ } }
    return $LASTEXITCODE
  } finally { $ErrorActionPreference = $prev }
}
function Find-Rclone {
  $c = Get-Command rclone -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($p in @("$env:LOCALAPPDATA\Microsoft\WinGet\Links\rclone.exe", "C:\Program Files\rclone\rclone.exe")) { if (Test-Path $p) { return $p } }
  return $null
}

if (-not (Test-Path $envFile)) { Stop-Setup "backend\.env not found. Run setup-first-time.bat first." }

Write-Step "1/4 Upload tool (rclone)"
$rc = Find-Rclone
if (-not $rc) {
  & winget install -e --id Rclone.Rclone --accept-package-agreements --accept-source-agreements
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
  $rc = Find-Rclone
  if (-not $rc) { Stop-Setup "rclone could not be installed. Check the internet connection and run this again." }
}
Write-Host (& $rc version | Select-Object -First 1)

Write-Step "2/4 Google sign-in"
[void](Invoke-Rclone @("listremotes") -Quiet)
$remotes = $script:rcOut
if ($remotes -contains "${remoteName}:") {
  Write-Host "Google Drive is already connected."
} else {
  Write-Host "A browser window opens: sign in with the SHOP's Google account and click Allow." -ForegroundColor Yellow
  $code = Invoke-Rclone @("config", "create", $remoteName, "drive", "scope=drive.file") -Live
  if ($code -ne 0) { Stop-Setup "Google sign-in did not finish. Run this again." }
}
function Show-RcError { $script:rcOut | Where-Object { $_ -and $_ -notmatch "client_id" } | Select-Object -Last 4 | ForEach-Object { Write-Host "   $_" -ForegroundColor Yellow } }
$code = Invoke-Rclone @("lsd", "${remoteName}:", "--max-depth", "1") -Quiet
if ($code -ne 0) {
  Write-Host "Google Drive did not answer. Reason:" -ForegroundColor Yellow
  Show-RcError
  if (($script:rcOut -join " ") -match "token|oauth|invalid_grant|unauthorized|401|403|find section|empty") {
    Write-Host "The Google sign-in is old or broken - signing in again. A browser opens: choose the SHOP Google account, then Allow." -ForegroundColor Yellow
    [void](Invoke-Rclone @("config", "delete", $remoteName) -Quiet)
    $code = Invoke-Rclone @("config", "create", $remoteName, "drive", "scope=drive.file") -Live
    if ($code -ne 0) { Stop-Setup "Google sign-in did not finish. Run this again." }
    $code = Invoke-Rclone @("lsd", "${remoteName}:", "--max-depth", "1") -Quiet
  }
  if ($code -ne 0) {
    Show-RcError
    Stop-Setup "Could not reach Google Drive (see the reason above). Check the internet and run this again."
  }
}
Write-Host "Connected to Google Drive."

Write-Step "3/4 Saving the setting"
$lines = @([IO.File]::ReadAllLines($envFile) | Where-Object { $_ -notmatch '^\s*BACKUP_RCLONE_REMOTE\s*=' -and $_ -notmatch '^\s*RCLONE\s*=' })
$lines += "BACKUP_RCLONE_REMOTE=`"$remote`""
$lines += "RCLONE=`"$rc`""
[IO.File]::WriteAllText($envFile, (($lines -join "`r`n") + "`r`n"), (New-Object Text.UTF8Encoding($false)))
Write-Host "Backups will go to Google Drive -> SreeMaa Backups"

Write-Step "4/4 Test: backup now and upload"
Push-Location $backend
try { & node scripts\backup.mjs; $ok = ($LASTEXITCODE -eq 0) } finally { Pop-Location }
Write-Host ""
if ($ok) {
  Write-Host "DONE. Open drive.google.com -> 'SreeMaa Backups' to see the backup." -ForegroundColor Green
} else {
  Write-Host "The local backup is fine, but the upload failed (see the message above). Run this again." -ForegroundColor Yellow
  exit 1
}
