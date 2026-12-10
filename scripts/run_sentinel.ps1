<#
.SYNOPSIS
    HKU GEA Corridor Sentinel — Windows Quick Launcher (Backend + Frontend).

.DESCRIPTION
    Launches the FastAPI + Dual-Axis Gimbal Vision backend alongside the Apple-HIG
    React frontend on Windows (PowerShell 5.1+ compatible).

    Modes:
      - Production Single-Server (default when frontend\dist exists):
          Serves both REST/WebSocket/MJPEG and the built web console at http://localhost:8000.
      - Dev Dual-Server (-Dev, or automatic fallback when frontend\dist is not built):
          Starts FastAPI backend on :8000 and Vite dev server on :5173 with live HMR,
          and stops the background backend cleanly on Ctrl+C exit.

.EXAMPLE
    .\scripts\run_sentinel.ps1 -Sim -OpenBrowser
.EXAMPLE
    .\scripts\run_sentinel.ps1 -Sim -Dev -OpenBrowser
.EXAMPLE
    .\scripts\run_sentinel.ps1 -BuildUi -Sim -OpenBrowser -Kiosk
.EXAMPLE
    .\scripts\run_sentinel.ps1 -SerialPort COM4 -CamIndex 0 -Model best.pt
#>

[CmdletBinding()]
param(
    [switch]$Sim,
    [switch]$Dev,
    [switch]$BuildUi,
    [switch]$InstallDeps,
    [switch]$OpenBrowser,
    [switch]$Kiosk,
    [string]$BindHost = "0.0.0.0",
    [int]$Port = 8000,
    [int]$FrontendPort = 5173,
    [string]$SerialPort = "auto",
    [int]$CamIndex = 0,
    [string]$Model = "best.pt"
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = (Resolve-Path (Join-Path $ScriptDir "..")).Path
$FrontendDir = Join-Path $ProjectRoot "frontend"
$FrontendDistIndex = Join-Path $FrontendDir "dist\index.html"

function Resolve-PythonCommand {
    # 1. Explicit env venv or project-local .venv
    $candidates = @()
    if ($env:SENTINEL_VENV) {
        $candidates += (Join-Path $env:SENTINEL_VENV "Scripts\python.exe")
    }
    $candidates += (Join-Path $ProjectRoot ".venv\Scripts\python.exe")

    foreach ($exe in $candidates) {
        if (Test-Path $exe) {
            return @{ Exe = $exe; PrefixArgs = @() }
        }
    }

    # 2. Windows Python Launcher (`py -3`)
    $pyCmd = Get-Command "py" -ErrorAction SilentlyContinue
    if ($pyCmd) {
        try {
            $probe = & $pyCmd.Source -3 -c "import sys; print(sys.executable)" 2>$null
            if ($LASTEXITCODE -eq 0 -and $probe) {
                return @{ Exe = $pyCmd.Source; PrefixArgs = @("-3") }
            }
        } catch {}
    }

    # 3. Direct python.exe (ignoring Windows Store stub aliases)
    $pythonCmd = Get-Command "python" -ErrorAction SilentlyContinue
    if ($pythonCmd -and ($pythonCmd.Source -notlike "*WindowsApps*")) {
        try {
            $probe = & $pythonCmd.Source -c "import sys; print(sys.executable)" 2>$null
            if ($LASTEXITCODE -eq 0 -and $probe) {
                return @{ Exe = $pythonCmd.Source; PrefixArgs = @() }
            }
        } catch {}
    }

    throw "Python 3.10+ not found. Install Python or create '.venv' in the repository root."
}

$Py = Resolve-PythonCommand

Write-Host ""
Write-Host "========================================================================" -ForegroundColor Cyan
Write-Host "  HKU GEA Corridor Sentinel — Windows Launcher" -ForegroundColor Cyan
Write-Host "========================================================================" -ForegroundColor Cyan
Write-Host "  Project Root : $ProjectRoot"
Write-Host "  Python       : $($Py.Exe) $($Py.PrefixArgs -join ' ')"
Write-Host "  Hardware     : $(if ($Sim) { 'SIMULATION (-Sim)' } else { "AUTO-DETECT (Serial=$SerialPort, Cam=$CamIndex)" })"
Write-Host "------------------------------------------------------------------------"

# Optional backend dependency installation
if ($InstallDeps) {
    Write-Host "[SETUP] Installing backend Python dependencies..." -ForegroundColor Yellow
    & $Py.Exe @($Py.PrefixArgs + @("-m", "pip", "install", "-r", (Join-Path $ProjectRoot "backend\requirements.txt")))
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install backend requirements."
    }
}

# Verify core backend dependencies (fastapi, uvicorn, numpy)
$depCheck = & $Py.Exe @($Py.PrefixArgs + @("-c", "import fastapi, uvicorn, pydantic, numpy; print('OK')")) 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "[ERROR] Missing backend Python packages (fastapi / uvicorn / pydantic / numpy)." -ForegroundColor Red
    Write-Host "        Install them with:" -ForegroundColor Yellow
    Write-Host "          .\scripts\run_sentinel.ps1 -InstallDeps -Sim" -ForegroundColor White
    Write-Host "        Or manually:" -ForegroundColor Yellow
    Write-Host "          $($Py.Exe) $($Py.PrefixArgs -join ' ') -m pip install -r backend\requirements.txt" -ForegroundColor White
    exit 1
}

# Optional frontend production build
if ($BuildUi) {
    $npmCmd = Get-Command "npm" -ErrorAction SilentlyContinue
    if (-not $npmCmd) {
        throw "-BuildUi requested, but 'npm' was not found in PATH."
    }
    Write-Host "[UI] Building frontend production bundle..." -ForegroundColor Yellow
    Push-Location $FrontendDir
    try {
        if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
            & npm install
            if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
        }
        & npm run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build failed." }
    } finally {
        Pop-Location
    }
}

# Build backend argument list
$backendArgs = @()
$backendArgs += $Py.PrefixArgs
$backendArgs += @(
    "-m", "backend.main",
    "--host", $BindHost,
    "--port", "$Port",
    "--serial", $SerialPort,
    "--cam", "$CamIndex",
    "--model", $Model
)
if ($Sim) {
    $backendArgs += "--sim"
}

$useDevMode = $Dev -or (-not (Test-Path $FrontendDistIndex))
$npmAvailable = [bool](Get-Command "npm" -ErrorAction SilentlyContinue)

if ($useDevMode -and $npmAvailable -and (Test-Path (Join-Path $FrontendDir "package.json"))) {
    # Prevent backend.main from opening a duplicate :8000 tab while Vite serves :5173
    $devBackendArgs = @($backendArgs + @("--no-open"))

    Write-Host "[MODE] Dual Dev Mode (FastAPI :$Port + Vite HMR :$FrontendPort)" -ForegroundColor Green
    Write-Host "       Web Console : http://localhost:$FrontendPort" -ForegroundColor Cyan
    Write-Host "       Backend API : http://localhost:$Port/docs" -ForegroundColor Cyan
    Write-Host "       Press Ctrl+C to stop both servers cleanly." -ForegroundColor DarkGray
    Write-Host ""

    $backendProc = $null
    try {
        $backendProc = Start-Process `
            -FilePath $Py.Exe `
            -ArgumentList $devBackendArgs `
            -WorkingDirectory $ProjectRoot `
            -NoNewWindow `
            -PassThru

        Start-Sleep -Seconds 2
        if ($backendProc.HasExited) {
            throw "Backend exited prematurely with code $($backendProc.ExitCode)."
        }

        if ($OpenBrowser) {
            Start-Process "http://localhost:$FrontendPort"
        }

        Push-Location $FrontendDir
        try {
            if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
                Write-Host "[UI] Installing frontend packages (first run)..." -ForegroundColor Yellow
                & npm install
                if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
            }
            & npm run dev -- --port $FrontendPort --host
        } finally {
            Pop-Location
        }
    } finally {
        if ($backendProc -and (-not $backendProc.HasExited)) {
            Write-Host ""
            Write-Host "[SHUTDOWN] Stopping Corridor Sentinel backend (PID $($backendProc.Id))..." -ForegroundColor Yellow
            Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue
        }
    }
} else {
    $prodBackendArgs = @($backendArgs)
    if ($OpenBrowser -or $Kiosk) {
        $prodBackendArgs += "--open"
        if ($Kiosk) {
            $prodBackendArgs += "--kiosk"
        }
    }

    $uiNote = if (Test-Path $FrontendDistIndex) {
        "Single-Server Production Mode (http://localhost:$Port)"
    } else {
        "Backend-Only Mode (frontend\dist not built; http://localhost:$Port/docs)"
    }
    Write-Host "[MODE] $uiNote" -ForegroundColor Green
    Write-Host "       Press Ctrl+C to stop." -ForegroundColor DarkGray
    Write-Host ""

    Push-Location $ProjectRoot
    try {
        & $Py.Exe @prodBackendArgs
    } finally {
        Pop-Location
    }
}
