
# Restart-AllServices.ps1
# Restarts the complete Skyrim RP server stack at scheduled times.
#
# Closes only the processes recorded by Start-AllServices.ps1.
# The restart scheduler itself remains running.

$ErrorActionPreference = "Stop"

$rootDir = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path

$processFile = Join-Path $PSScriptRoot "runtime\managed-processes.json"
$startupScript = Join-Path $PSScriptRoot "Start-AllServices.ps1"

$restartTimes = @(
    "02:26",
    "14:26"
)

$restartDelaySeconds = 10

function Get-NextRestartTime {
    $now = Get-Date

    foreach ($time in $restartTimes) {
        $parts = $time.Split(":")
        $candidate = $now.Date.AddHours([int]$parts[0]).AddMinutes([int]$parts[1])

        if ($candidate -gt $now) {
            return $candidate
        }
    }

    $parts = $restartTimes[0].Split(":")
    return $now.Date.AddDays(1).AddHours([int]$parts[0]).AddMinutes([int]$parts[1])
}

function Stop-ManagedServices {
    Write-Host ""
    Write-Host "Reading managed process list..." -ForegroundColor Cyan

    if (-not (Test-Path -LiteralPath $processFile)) {
        Write-Warning "Process manifest not found: $processFile"
        Write-Warning "Cannot safely identify which processes belong to this server."
        return $false
    }

    try {
        $manifest = Get-Content -Raw -LiteralPath $processFile | ConvertFrom-Json
    }
    catch {
        Write-Host "Could not read the process manifest." -ForegroundColor Red
        Write-Host $_.Exception.Message
        return $false
    }

    $processes = @($manifest.Processes)

    if ($processes.Count -eq 0) {
        Write-Warning "The process manifest contains no managed processes."
        return $false
    }

    # Stop the game server first, followed by the supporting services.
    $stopOrder = @(
        "SkyMP Server",
        "Game API",
        "Discord Bot",
        "Web Panel"
    )

    foreach ($name in $stopOrder) {
        $entry = $processes |
            Where-Object { $_.Name -eq $name } |
            Select-Object -First 1

        if ($null -eq $entry) {
            Write-Warning "$name was not found in the process manifest."
            continue
        }

        $processId = [int]$entry.PID

        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue

        if ($null -eq $process) {
            Write-Host "$name is already stopped." -ForegroundColor Yellow
            continue
        }

        # Confirm the process still matches the original recorded start time.
        # This helps prevent killing an unrelated process if Windows reused a PID.
        try {
            $actualStart = $process.StartTime.ToUniversalTime()
            $recordedStart = ([datetime]$entry.StartedAt).ToUniversalTime()
            $difference = [math]::Abs(($actualStart - $recordedStart).TotalSeconds)

            if ($difference -gt 120) {
                Write-Warning "$name PID $processId does not match its recorded start time. Skipping it."
                continue
            }
        }
        catch {
            Write-Warning "Could not verify $name PID $processId. Skipping it."
            continue
        }

        Write-Host "Stopping $name (PID $processId)..." -ForegroundColor Yellow

        # /T terminates its child process tree.
        # /F forces termination, as explicitly approved for this restart system.
        & taskkill.exe /PID $processId /T /F

        Start-Sleep -Seconds 2

        if (Get-Process -Id $processId -ErrorAction SilentlyContinue) {
            Write-Host "WARNING: $name may still be running." -ForegroundColor Red
        }
        else {
            Write-Host "$name stopped." -ForegroundColor Green
        }
    }

    return $true
}

Write-Host ""
Write-Host "============================================" -ForegroundColor Cyan
Write-Host "       OATHBOUND RESTART SCHEDULER" -ForegroundColor Cyan
Write-Host "============================================" -ForegroundColor Cyan
Write-Host "Scheduled restarts: 13:00 PM and 6:00 PM"
Write-Host "Time zone: Windows VPS local time"
Write-Host "Restart scope: All four server services"
Write-Host ""

while ($true) {

    $nextRestart = Get-NextRestartTime

    Write-Host "Next restart: $($nextRestart.ToString('yyyy-MM-dd hh:mm tt'))" -ForegroundColor Yellow

    # Wait until the scheduled time.
    while ((Get-Date) -lt $nextRestart) {
        Start-Sleep -Seconds 5
    }

    Write-Host ""
    Write-Host "Scheduled restart starting!" -ForegroundColor Red
    Write-Host "Closing all managed server services..." -ForegroundColor Yellow

    $stopped = Stop-ManagedServices

    if (-not $stopped) {
        Write-Host ""
        Write-Host "Restart aborted because the managed processes could not be safely identified." -ForegroundColor Red
        Write-Host "The next scheduled attempt will occur at the next restart time."
        continue
    }

    Write-Host ""
    Write-Host "Waiting $restartDelaySeconds seconds..." -ForegroundColor Cyan
    Start-Sleep -Seconds $restartDelaySeconds

    Write-Host ""
    Write-Host "Starting all server services again..." -ForegroundColor Green

    if (-not (Test-Path -LiteralPath $startupScript)) {
        Write-Host "Startup script not found: $startupScript" -ForegroundColor Red
        continue
    }

    # SkipRestartScheduler prevents creating a second scheduler instance.
    & powershell.exe `
        -NoProfile `
        -ExecutionPolicy Bypass `
        -File $startupScript `
        -SkipRestartScheduler

    if ($LASTEXITCODE -ne 0) {
        Write-Host "Startup script returned exit code $LASTEXITCODE." -ForegroundColor Red
    }
    else {
        Write-Host "Server startup sequence completed." -ForegroundColor Green
    }

    Write-Host ""
    Write-Host "Next scheduled restart will be calculated automatically."
}
