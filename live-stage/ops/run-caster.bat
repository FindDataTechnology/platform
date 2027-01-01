@echo off
rem start caster (needs Chrome CDP 9222)
setlocal
for %%I in ("%~dp0..") do set "STAGE=%%~fI"
cd /d "%STAGE%"
if not exist "%STAGE%\out" mkdir "%STAGE%\out"
node "%STAGE%\server\caster.mjs" >> "%STAGE%\out\caster.log" 2>&1
