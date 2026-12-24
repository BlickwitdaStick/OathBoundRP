# Start-AllServices.ps1
# Orchestration script that starts every server service at once.
#
# This script used to only check that `.env` existed and launch `node` in a
# new window. If `node_modules` was missing, the service died on the first
# `require()` in a window nobody was watching -- and the orchestration
# printed "done" with the panel dead. Now each service is actually checked
# before it starts, and whatever is missing is said out loud.

param(
  [switch]$SkipRestartScheduler
)

$ErrorActionPreference = "Stop"

$rootDir = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path

$runtimeDir = Join-Path $PSScriptRoot "runtime"
$processFile = Join-Path $runtimeDir "managed-processes.json"
$schedulerScript = Join-Path $PSScriptRoot "Restart-AllServices.ps1"

New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null

$managedProcesses = @()

function Save-ManagedProcesses {
  $tempFile = "$processFile.tmp"

  $data = @{
    UpdatedAt = (Get-Date).ToString("o")
    Processes = @($managedProcesses)
  }

  $data | ConvertTo-Json -Depth 5 |
    Set-Content -LiteralPath $tempFile -Encoding UTF8

  Move-Item -LiteralPath $tempFile -Destination $processFile -Force
}

function Start-ManagedProcess {
  param(
    [string]$Name,
    [string]$FilePath,
    [string]$Arguments,
    [string]$WorkingDirectory
  )

  $process = Start-Process `
    -FilePath $FilePath `
    -ArgumentList $Arguments `
    -WorkingDirectory $WorkingDirectory `
    -WindowStyle Normal `
    -PassThru

  $managedProcesses += @{
    Name = $Name
    PID = $process.Id
    StartedAt = (Get-Date).ToString("o")
  }

  Save-ManagedProcesses

  Write-Host "$Name started. PID: $($process.Id)" -ForegroundColor Green
}

# Each service: folder, entry file, and whether it needs a .env to work.
$services = @(
  @{ Name = "Web Panel";      Path = "apps\web";         Entry = "server.js"; RequiresEnv = $true },
  @{ Name = "Discord Bot";    Path = "apps\bot-discord"; Entry = "index.js";  RequiresEnv = $true },
  @{ Name = "Game API";       Path = "apps\game-api";    Entry = "server.js"; RequiresEnv = $true }
)

Write-Host "Starting all Oathbound services..." -ForegroundColor Cyan
Write-Host ""

# -- Pre-check ----------------------------------------------------------------

$problems = @()
$ready = @()

foreach ($svc in $services) {
  $dir = Join-Path $rootDir $svc.Path
  $envFile = Join-Path $dir ".env"
  $nodeModules = Join-Path $dir "node_modules"
  $entry = Join-Path $dir $svc.Entry

  if (-not (Test-Path -LiteralPath $entry)) {
    $problems += "$($svc.Name): entry file not found ($($svc.Path)\$($svc.Entry))."
    continue
  }

  if ($svc.RequiresEnv -and -not (Test-Path -LiteralPath $envFile)) {
    $problems += "$($svc.Name): .env is missing. Copy it from $($svc.Path)\.env.example and fill it in."
    continue
  }

  if (-not (Test-Path -LiteralPath $nodeModules)) {
    $problems += "$($svc.Name): dependencies not installed. Run: cd $($svc.Path); npm ci"
    continue
  }

  $ready += $svc
}

# -- Sync server-hosted mods ---------------------------------------------------

$syncScript = Join-Path $rootDir "apps\game-api\scripts\sync-client-mods.js"

if (Test-Path -LiteralPath $syncScript) {
  Write-Host "Syncing server mods (skymp\client-mods)..." -ForegroundColor Cyan

  Push-Location (Join-Path $rootDir "apps\game-api")

  try {
    & node "scripts\sync-client-mods.js"

    if ($LASTEXITCODE -ne 0) {
      Write-Host "Failed to sync skymp\client-mods. Fix it and run again." -ForegroundColor Red
      Read-Host "Press Enter to close" | Out-Null
      exit 1
    }
  }
  finally {
    Pop-Location
  }

  Write-Host ""
}

# -- Mods manifest ------------------------------------------------------------

$manifestPath = Join-Path $rootDir "apps\game-api\mods.json"

if (-not (Test-Path -LiteralPath $manifestPath)) {
  Write-Warning "apps\game-api\mods.json does not exist: /mods.json will answer 503 and no player can get in."
  Write-Warning "Generate it with the existing manifest generation script."
  Write-Host ""
}

# -- Database schema check ----------------------------------------------------

$gamemodeDir = Join-Path $rootDir "skymp\gamemode"

if (Test-Path -LiteralPath (Join-Path $gamemodeDir "node_modules")) {
  Push-Location $gamemodeDir

  try {
    $driftOutput = & node "scripts\check-schema-drift.js" 2>&1

    if ($LASTEXITCODE -ne 0) {
      Write-Warning "Database is out of sync with the migrations. Services will start, but may fail at runtime."

      foreach ($line in $driftOutput) {
        Write-Host "  $line" -ForegroundColor Yellow
      }

      Write-Host ""
    }
  }
  catch {
    Write-Warning "Could not check the schema: $($_.Exception.Message)"
  }
  finally {
    Pop-Location
  }
}

if ($problems.Count -gt 0) {
  Write-Host "Services that will NOT start:" -ForegroundColor Red

  foreach ($problem in $problems) {
    Write-Host "  - $problem" -ForegroundColor Red
  }

  Write-Host ""
}

if ($ready.Count -eq 0) {
  Write-Host "No service is ready to start. Fix the items above and run again." -ForegroundColor Red
  Read-Host "Press Enter to close" | Out-Null
  exit 1
}

# -- Boot ---------------------------------------------------------------------

# Start with a fresh process manifest for this server startup.
$managedProcesses = @()
Save-ManagedProcesses

$i = 0

foreach ($svc in $ready) {
  $i++

  $serviceDir = Join-Path $rootDir $svc.Path

  Write-Host "[$i/$($ready.Count + 1)] Starting $($svc.Name)..." -ForegroundColor Yellow

  Start-ManagedProcess `
    -Name $svc.Name `
    -FilePath "node" `
    -Arguments $svc.Entry `
    -WorkingDirectory $serviceDir
}

Write-Host "[$($ready.Count + 1)/$($ready.Count + 1)] Starting SkyMP Server..." -ForegroundColor Yellow

$serverLauncher = Join-Path $PSScriptRoot "Start-Phase0Server.ps1"

Start-ManagedProcess `
  -Name "SkyMP Server" `
  -FilePath "powershell.exe" `
  -Arguments "-NoProfile -ExecutionPolicy Bypass -File `"$serverLauncher`"" `
  -WorkingDirectory $rootDir

Write-Host ""

if ($problems.Count -gt 0) {
  Write-Host "Orchestration PARTIALLY done: $($ready.Count) of $($services.Count) services started." -ForegroundColor Yellow
}
else {
  Write-Host "Orchestration done: all services started." -ForegroundColor Green
}

Write-Host "To play, open the Launcher in the apps\launcher folder." -ForegroundColor Green

# -- Start the restart scheduler ---------------------------------------------

if (-not $SkipRestartScheduler) {
  if (-not (Test-Path -LiteralPath $schedulerScript)) {
    Write-Warning "Restart scheduler not found. Automatic restarts are not enabled."
  }
  else {
    Write-Host ""
    Write-Host "Starting automatic restart scheduler..." -ForegroundColor Cyan

    Start-Process `
      -FilePath "powershell.exe" `
      -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$schedulerScript`"" `
      -WorkingDirectory $rootDir `
      -WindowStyle Normal
  }
}
