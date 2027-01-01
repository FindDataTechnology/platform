@echo off
rem start brain (danmaku -> answer -> director); must be launched by task fd-live-brain in the interactive session for audio
setlocal
for %%I in ("%~dp0..") do set "STAGE=%%~fI"
cd /d "%STAGE%"
if not exist "%STAGE%\out" mkdir "%STAGE%\out"
node "%STAGE%\server\brain.mjs" >> "%STAGE%\out\brain.log" 2>&1
