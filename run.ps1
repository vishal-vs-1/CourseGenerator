# Course Generator launcher - run with:  .\run.ps1  (or right-click > Run with PowerShell)
# Starts the app at http://127.0.0.1:8081/ and opens the browser.

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# Make the src layout importable without installing the package.
$env:PYTHONPATH = Join-Path $PSScriptRoot "src"

# Speech-to-text for caption-less videos, plus the visual (OCR) pass.
# Comment these two lines out for lightweight mode.
$env:COURSE_VISUAL = "1"
# Stage pools: subtitles first for all videos, then media downloads; ASR/OCR serialized.
# 2 subtitle threads race YouTube captions; on the first timedtext 429 the
# source latches to media+ASR for the rest (see YouTubeSource).
$env:COURSE_SUBTITLE_THREADS = "2"
# 4 parallel media downloads; starts stay gate-spaced, transfers share bandwidth.
$env:COURSE_DOWNLOAD_THREADS = "4"
$env:COURSE_ML_THREADS = "2"
# Playlist videos register in batches of 10: a batch drains through ML in
# ~15 min, so the timedtext quota window resets before the next batch.
$env:COURSE_PLAYLIST_BATCH_SIZE = "10"
# When a batch finishes ingestion, auto-build its topics/notes/quiz while
# the next batch ingests in parallel.
$env:COURSE_AUTO_BUILD_BATCHES = "1"

# ASR on the GPU: fp32 Parakeet v2 export, measured ~7x faster than CPU with
# identical transcripts. Needs the CUDA sherpa-onnx wheel + ~4 GB VRAM.
# CPU fallback: comment these two lines out (default is int8 on CPU).
$env:COURSE_ASR_PROVIDER = "cuda"
$env:COURSE_ASR_MODEL_DIR = "data\models\parakeet-tdt-0.6b-v2-fp32"
# 30s chunks: at 120s the second decode on a 4 GB card degrades ~8x
# (VRAM pressure); 30s decodes stay ~0.3s each with stable ~3.3 GB VRAM.
$env:COURSE_ASR_CHUNK_SECONDS = "30"

$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) { $python = Get-Command py -ErrorAction SilentlyContinue }
if (-not $python) { throw "Python not found on PATH. Install Python 3.12+ and retry." }

# Refuse to start over an existing server: a stale instance on 8081 would
# make the browser open the old app while this window errors confusingly.
$busy = Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue
if ($busy) {
    throw "Port 8081 is already in use (PID $($busy.OwningProcess)). Stop it first, e.g.: taskkill /PID $($busy.OwningProcess) /T /F"
}

Write-Host ""
Write-Host " Course Generator is starting at http://127.0.0.1:8081/"
Write-Host " Enter your gateway key at http://127.0.0.1:8081/app/settings"
Write-Host " Press Ctrl+C to stop."
Write-Host ""

Start-Job -ScriptBlock { Start-Sleep -Seconds 2; Start-Process "http://127.0.0.1:8081/" } | Out-Null
& $python.Source -m uvicorn course_generator.web.app:create_app --factory --host 127.0.0.1 --port 8081
