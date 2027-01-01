@echo off
rem start danmaku fetcher (douyin live WS -> <StageRoot>\danmaku.jsonl)
rem room: config\room.txt (written by install) > LIVE_ROOM_ID > default 2788600426
rem python: config\python.txt (written by install) > python in PATH
setlocal
for %%I in ("%~dp0..") do set "STAGE=%%~fI"
set "FETCH=%STAGE%\fetcher"
if not exist "%FETCH%\run_fetcher.py" if exist "%STAGE%\DouyinLiveWebFetcher\run_fetcher.py" set "FETCH=%STAGE%\DouyinLiveWebFetcher"
if not exist "%FETCH%\run_fetcher.py" (
  echo run-fetcher: missing %STAGE%\fetcher\run_fetcher.py 1>&2
  exit /b 2
)
set "ROOM="
if exist "%STAGE%\config\room.txt" set /p ROOM=<"%STAGE%\config\room.txt"
if not defined ROOM set "ROOM=%LIVE_ROOM_ID%"
if not defined ROOM set "ROOM=2788600426"
set "PY="
if exist "%STAGE%\config\python.txt" set /p PY=<"%STAGE%\config\python.txt"
if not defined PY set "PY=python"
if not exist "%STAGE%\out" mkdir "%STAGE%\out"
cd /d "%FETCH%"
set "PYTHONIOENCODING=utf-8"
set "LIVE_STAGE_ROOT=%STAGE%"
"%PY%" -u run_fetcher.py %ROOM% >> "%STAGE%\out\fetcher.log" 2>&1
