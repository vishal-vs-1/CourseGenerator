@echo off
rem Course Generator launcher - double-click to run the app on http://127.0.0.1:8081/
rem Keep this window open while using the app. Close it (Ctrl+C) to stop.
setlocal
cd /d "%~dp0"

rem Make the src layout importable without installing the package.
set "PYTHONPATH=%~dp0src"

rem Local speech-to-text (Parakeet via sherpa-onnx, model downloads once) and the visual (OCR) pass.
rem Comment the visual line out to run in lightweight (transcript-only) mode.
set "COURSE_VISUAL=1"
rem Stage pools: subtitles first for all videos, then media downloads; ASR/OCR serialized.
rem 2 subtitle threads race Youtube captions; on the first timedtext 429 the
rem source latches to media+ASR for the rest (see YouTubeSource).
set "COURSE_SUBTITLE_THREADS=2"
rem 4 parallel media downloads; starts stay gate-spaced, transfers share bandwidth.
set "COURSE_DOWNLOAD_THREADS=4"
set "COURSE_ML_THREADS=2"
rem Playlist videos register in batches of 10: a batch drains through ML in
rem ~15 min, so the timedtext quota window resets before the next batch.
set "COURSE_PLAYLIST_BATCH_SIZE=10"
rem When a batch finishes ingestion, auto-build its topics/notes/quiz while
rem the next batch ingests in parallel.
set "COURSE_AUTO_BUILD_BATCHES=1"

rem ASR on the GPU: fp32 Parakeet v2 export, measured ~7x faster than CPU with
rem identical transcripts. Needs the CUDA sherpa-onnx wheel + ~4 GB VRAM.
rem CPU fallback: comment these two lines out (default is int8 on CPU).
set "COURSE_ASR_PROVIDER=cuda"
set "COURSE_ASR_MODEL_DIR=data\models\parakeet-tdt-0.6b-v2-fp32"
rem 30s chunks: at 120s the second decode on a 4 GB card degrades ~8x
rem (VRAM pressure); 30s decodes stay ~0.3s each with stable ~3.3 GB VRAM.
set "COURSE_ASR_CHUNK_SECONDS=30"

rem Pick a Python interpreter: python on PATH, else the py launcher.
set "PYEXE=python"
where python >nul 2>nul || set "PYEXE=py -3"

rem Refuse to start over an existing server: a stale instance on 8081 would
rem make the browser open the old app while this window errors confusingly.
netstat -ano | findstr ":8081" | findstr "LISTENING" >nul
if not errorlevel 1 (
  echo Port 8081 is already in use by a running server.
  echo Stop it first, e.g. taskkill /PID ^<pid^> /T /F with the PID from: netstat -ano ^| findstr :8081
  pause
  exit /b 1
)

echo.
echo  Course Generator is starting at http://127.0.0.1:8081/
echo  Enter your gateway key at http://127.0.0.1:8081/app/settings
echo  Close this window or press Ctrl+C to stop.
echo.

rem Open the browser once the server has had a moment to start.
rem (ping used as a ~2s delay; timeout.exe fails under redirected stdin.)
start "" /b cmd /c "ping 127.0.0.1 -n 3 >nul & start http://127.0.0.1:8081/"

%PYEXE% -m uvicorn course_generator.web.app:create_app --factory --host 127.0.0.1 --port 8081

echo.
echo  Server stopped. Press any key to close.
pause >nul
endlocal
