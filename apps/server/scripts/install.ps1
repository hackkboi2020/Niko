<#
.SYNOPSIS
  NIKO one-command setup for Windows (non-admin friendly).

.DESCRIPTION
  Installs/validates prerequisites, configures Ollama for 4-device home use, pulls the
  recommended local model (qwen3.5:4b by default), and creates a double-click launcher.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install.ps1
  powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Model qwen3.5:2b -ContextLength 4096
#>
param(
  [string]$Model = "qwen3.5:4b",
  [int]$ContextLength = 8192,
  [int]$Parallel = 2,
  [int]$Port = 8787,
  [string]$WhisperModel = "base-q5_1",
  [switch]$SkipPull,
  [switch]$SkipVoice
)

$ErrorActionPreference = "Stop"

function Write-Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "  [ok] $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "  [!] $msg" -ForegroundColor Yellow }

# 1. Node.js check
Write-Step "Checking Node.js"
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  throw "Node.js 22.5+ is required. Install from https://nodejs.org (LTS) and re-run this script."
}
$nodeVer = (& node --version).Trim()
$nodeParts = $nodeVer.TrimStart('v').Split('.')
$nodeMajor = [int]$nodeParts[0]
$nodeMinor = if ($nodeParts.Length -gt 1) { [int]$nodeParts[1] } else { 0 }
if ($nodeMajor -lt 22 -or ($nodeMajor -eq 22 -and $nodeMinor -lt 5)) { throw "Node.js 22.5+ is required (found $nodeVer)." }
Write-Ok "Node.js $nodeVer"

# 2. Locate or install Ollama
Write-Step "Checking Ollama"
$ollama = Get-Command ollama -ErrorAction SilentlyContinue
if (-not $ollama) {
  $candidate = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
  if (Test-Path $candidate) { $ollama = Get-Item $candidate }
}
if (-not $ollama) {
  Write-Warn "Ollama is not installed. Trying winget (user scope)..."
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    try { & winget install --id Ollama.Ollama -e --accept-source-agreements --accept-package-agreements --scope user } catch { Write-Warn "winget failed: $_" }
  }
  $candidate = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
  if (Test-Path $candidate) { $ollama = Get-Item $candidate }
}
if (-not $ollama) {
  Write-Warn "Ollama still not found. Download and install it from https://ollama.com/download/windows, then re-run this script."
  exit 1
}
Write-Ok "Ollama found at $($ollama.Source ?? $ollama.FullName)"

# 3. Configure Ollama environment for a multi-device home server (persistent user variables)
Write-Step "Configuring Ollama for NIKO"
$envSettings = @{
  "OLLAMA_NUM_PARALLEL"     = "$Parallel"
  "OLLAMA_CONTEXT_LENGTH"   = "$ContextLength"
  "OLLAMA_MAX_LOADED_MODELS"= "1"
  "OLLAMA_FLASH_ATTENTION"  = "1"
  "OLLAMA_KV_CACHE_TYPE"    = "q8_0"
  "OLLAMA_KEEP_ALIVE"       = "30m"
}
foreach ($kv in $envSettings.GetEnumerator()) {
  [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, "User")
  Set-Item -Path "Env:$($kv.Key)" -Value $kv.Value
  Write-Ok "$($kv.Key)=$($kv.Value)"
}
Write-Host "  (Restart Ollama from the tray after setup so it picks up these variables.)"

# 4. Make sure Ollama server is running
Write-Step "Starting Ollama if needed"
try {
  $null = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 2
  Write-Ok "Ollama is already running"
} catch {
  try {
    Start-Process -FilePath $ollama.FullName -ArgumentList "serve" -WindowStyle Hidden
    Start-Sleep -Seconds 3
    $null = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3
    Write-Ok "Ollama server started"
  } catch {
    Write-Warn "Could not start Ollama automatically. Open the Ollama app from the Start menu, then re-run."
  }
}

# 5. Pull the recommended model
if ($SkipPull) {
  Write-Step "Skipping model pull (-SkipPull)"
} else {
  Write-Step "Pulling model $Model (this downloads several GB the first time)"
  & $ollama.FullName pull $Model
  if ($LASTEXITCODE -ne 0) { Write-Warn "Model pull failed. Check the model name: '$Model' (recommended: qwen3.5:4b; small devices: qwen3.5:2b, qwen3.5:0.8b)." }
  else { Write-Ok "Model $Model is ready" }
}

# 6. Optional voice services: natural TTS (edge-tts) + accurate ears (whisper.cpp)
if ($SkipVoice) {
  Write-Step "Skipping voice services (-SkipVoice)"
} else {
  $voiceSetup = Join-Path $PSScriptRoot "setup-voice.ps1"
  if (Test-Path $voiceSetup) {
    try { & $voiceSetup -WhisperModel $WhisperModel }
    catch { Write-Warn "Voice setup failed: $_ (you can re-run setup-voice.ps1 later; typing and Android voice still work)." }
  }
}

# 7. Locate the server bundle and create launcher
Write-Step "Creating launcher"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverCandidates = @(
  (Join-Path $scriptDir "niko-server.mjs"),
  (Join-Path $scriptDir "..\niko-server.mjs"),
  (Join-Path $scriptDir "..\dist\niko-server.mjs")
)
$serverPath = $serverCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $serverPath) {
  Write-Warn "niko-server.mjs not found next to this script. Download NIKO-Server.zip from the GitHub Releases page and extract it first."
  exit 1
}
$serverDir = Split-Path -Parent $serverPath
$launcher = Join-Path $serverDir "Start-NIKO-Server.cmd"
$launcherContent = @"
@echo off
title NIKO Server
if exist "%~dp0Start-NIKO-Voice.cmd" call "%~dp0Start-NIKO-Voice.cmd"
set NIKO_PROVIDER=auto
set NIKO_MODEL=$Model
set NIKO_CONTEXT_TOKENS=$ContextLength
set NIKO_PORT=$Port
set NIKO_MAX_SESSIONS=4
set NIKO_DATA_DIR=%~dp0data
node "%~dp0$(Split-Path -Leaf $serverPath)"
pause
"@
Set-Content -Path $launcher -Value $launcherContent -Encoding ASCII
Write-Ok "Launcher created: $launcher"

Write-Host "`nNIKO is ready!" -ForegroundColor Green
Write-Host "  1. Double-click Start-NIKO-Server.cmd (keep the window open). It also starts voice services if installed."
Write-Host "  2. Open the NIKO desktop app, double-tap the bubble, set the server URL to http://127.0.0.1:$Port (or use Discover on phones)."
Write-Host "  3. Voice: natural neural voice output and whisper.cpp voice input are auto-detected; tap the bubble to talk."
Write-Host "  Tip: 4GB VRAM? Keep context at 8192 and set Parallel to 1 if answers feel slow.`n"
