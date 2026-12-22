<#
.SYNOPSIS
  NIKO voice setup for Windows: natural text-to-speech + accurate speech-to-text.

.DESCRIPTION
  - Voice output: private Python environment with edge-tts (natural neural voices, ~15 MB,
    needs internet while speaking). Starts on http://127.0.0.1:8880 and is auto-detected.
  - Voice input: whisper.cpp server + a multilingual Whisper model. Starts on
    http://127.0.0.1:8081 and is auto-detected by the NIKO server.
  - Creates Start-NIKO-Voice.cmd next to niko-server.mjs.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File setup-voice.ps1
  powershell -ExecutionPolicy Bypass -File setup-voice.ps1 -WhisperModel small-q5_1
  powershell -ExecutionPolicy Bypass -File setup-voice.ps1 -SkipTts
#>
param(
  [string]$WhisperModel = "base-q5_1",
  [switch]$SkipTts,
  [switch]$SkipStt
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Write-Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "  [ok] $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "  [!] $msg" -ForegroundColor Yellow }

$scriptDir = $PSScriptRoot
$serverCandidates = @(
  (Join-Path $scriptDir "niko-server.mjs"),
  (Join-Path $scriptDir "..\niko-server.mjs"),
  (Join-Path $scriptDir "..\dist\niko-server.mjs")
)
$serverFile = $serverCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
$serverDir = if ($serverFile) { Split-Path -Parent $serverFile } else { $scriptDir }
Write-Host "Server folder: $serverDir"

$bridgeCandidates = @(
  (Join-Path $serverDir "voice-bridge.py"),
  (Join-Path $scriptDir "voice-bridge.py")
)
$bridgePath = $bridgeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

function Download-File($url, $dest) {
  $tmp = "$dest.part"
  if (Test-Path $tmp) { Remove-Item -Force $tmp }
  & curl.exe -L --fail --silent --show-error --retry 2 -o $tmp $url
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $tmp)) {
    if (Test-Path $tmp) { Remove-Item -Force $tmp }
    throw "Download failed: $url"
  }
  Move-Item -Force $tmp $dest
}

# ---------------------------------------------------------------- TTS (edge-tts)
if ($SkipTts) {
  Write-Step "Skipping voice output (-SkipTts)"
} else {
  Write-Step "Setting up natural voice output (edge-tts)"
  if (-not $bridgePath) {
    Write-Warn "voice-bridge.py was not found next to this script. Skipping voice output."
  } else {
    $venvDir = Join-Path $serverDir ".voice-venv"
    $venvPython = Join-Path $venvDir "Scripts\python.exe"
    if (-not (Test-Path $venvPython)) {
      $py = $null
      foreach ($cand in @("py", "python", "python3")) {
        $cmd = Get-Command $cand -ErrorAction SilentlyContinue
        if ($cmd) {
          try {
            $ver = & $cmd.Source -c "import sys; print(sys.version_info[0]*100+sys.version_info[1])" 2>$null
            if ($LASTEXITCODE -eq 0 -and [int]$ver -ge 309) { $py = $cmd.Source; break }
          } catch { }
        }
      }
      if (-not $py) {
        Write-Warn "Python 3.9+ was not found. Install it from https://www.python.org/downloads/ (or Microsoft Store) and re-run."
      } else {
        & $py -m venv $venvDir
        if (-not (Test-Path $venvPython)) { Write-Warn "Could not create Python environment in $venvDir" }
      }
    }
    if (Test-Path $venvPython) {
      $hasEdge = $false
      try { & $venvPython -c "import edge_tts" 2>$null; if ($LASTEXITCODE -eq 0) { $hasEdge = $true } } catch { }
      if (-not $hasEdge) {
        Write-Host "  Installing edge-tts..."
        & $venvPython -m pip install --quiet --disable-pip-version-check --no-cache-dir edge-tts
        & $venvPython -c "import edge_tts" 2>$null
        if ($LASTEXITCODE -eq 0) { $hasEdge = $true }
      }
      if ($hasEdge) {
        Write-Ok "edge-tts ready ($venvPython)"
      } else {
        Write-Warn "edge-tts could not be installed (no internet or unsupported Python version)."
      }
    }
  }
}

# ---------------------------------------------------------------- STT (whisper.cpp)
$whisperServerPath = $null
$whisperModelPath = $null
if ($SkipStt) {
  Write-Step "Skipping voice input (-SkipStt)"
} else {
  Write-Step "Setting up accurate voice input (whisper.cpp)"
  if ($WhisperModel -notmatch '^[a-zA-Z0-9._-]+$') {
    Write-Warn "Invalid -WhisperModel name: $WhisperModel"
  } else {
    $voiceDir = Join-Path $serverDir "voice"
    $whisperDir = Join-Path $voiceDir "whisper"
    New-Item -ItemType Directory -Force -Path $whisperDir | Out-Null

    $existing = Get-ChildItem -Path $whisperDir -Recurse -Filter "whisper-server.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($existing) {
      $whisperServerPath = $existing.FullName
      Write-Ok "whisper-server.exe already present"
    } else {
      $zipUrl = "https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip"
      $zipPath = Join-Path $voiceDir "whisper-bin-x64.zip"
      try {
        Write-Host "  Downloading whisper.cpp server..."
        Download-File $zipUrl $zipPath
        Expand-Archive -Path $zipPath -DestinationPath $whisperDir -Force
        Remove-Item -Force $zipPath -ErrorAction SilentlyContinue
        $found = Get-ChildItem -Path $whisperDir -Recurse -Filter "whisper-server.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($found) {
          $whisperServerPath = $found.FullName
          Write-Ok "whisper-server.exe ready"
        } else {
          Write-Warn "whisper-server.exe was not found inside the downloaded archive."
        }
      } catch {
        Write-Warn "Could not download whisper.cpp: $_"
      }
    }

    $modelName = "ggml-$WhisperModel.bin"
    $modelPath = Join-Path $voiceDir $modelName
    if (Test-Path $modelPath) {
      $whisperModelPath = $modelPath
      Write-Ok "Whisper model $modelName already present"
    } else {
      $modelUrl = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$modelName"
      try {
        Write-Host "  Downloading Whisper model $WhisperModel (multilingual)..."
        Download-File $modelUrl $modelPath
        $whisperModelPath = $modelPath
        Write-Ok "Whisper model ready ($([math]::Round((Get-Item $modelPath).Length / 1MB, 1)) MB)"
      } catch {
        Write-Warn "Could not download Whisper model '$WhisperModel' ($modelUrl): $_"
        Write-Warn "Try another model name: base-q5_1 (fast), small-q5_1 (more accurate, ~190 MB)."
      }
    }
  }
}

# ---------------------------------------------------------------- launcher
if (-not $SkipTts -or -not $SkipStt) {
  Write-Step "Writing Start-NIKO-Voice.cmd"
  $launcher = Join-Path $serverDir "Start-NIKO-Voice.cmd"
  $lines = @(
    "@echo off",
    "title NIKO Voice",
    "rem Starts NIKO's natural voice (TTS) and ears (STT). Safe to run more than once."
  )
  $venvPython = Join-Path $serverDir ".voice-venv\Scripts\python.exe"
  if (-not $SkipTts -and $bridgePath -and (Test-Path $venvPython)) {
    $lines += "start `"NIKO TTS`" /min `"$venvPython`" `"$bridgePath`" --port 8880"
  }
  if (-not $SkipStt -and $whisperServerPath -and $whisperModelPath) {
    $lines += "start `"NIKO Ears`" /min `"$whisperServerPath`" -m `"$whisperModelPath`" --host 127.0.0.1 --port 8081"
  }
  $lines += "echo NIKO voice services are starting in the background (TTS :8880, ears :8081)."
  $lines += "`"%SystemRoot%\System32\timeout.exe`" /t 2 /nobreak >nul"
  Set-Content -Path $launcher -Value ($lines -join "`r`n") -Encoding ASCII
  Write-Ok "Launcher created: $launcher"
}

Write-Host "`nVoice setup finished." -ForegroundColor Green
Write-Host "  Start-NIKO-Server.cmd starts the voice services automatically when they are installed."
Write-Host "  Voice output (natural neural voices) needs internet while speaking."
Write-Host "  Voice input runs fully offline after the model download. Better accuracy: -WhisperModel small-q5_1`n"
