@echo off
rem pregen TTS cache (scripts\pregen.mjs)
setlocal
for %%I in ("%~dp0..") do set "STAGE=%%~fI"
cd /d "%STAGE%"
if not exist "%STAGE%\out" mkdir "%STAGE%\out"
node "%STAGE%\scripts\pregen.mjs" > "%STAGE%\out\pregen4.log" 2>&1
