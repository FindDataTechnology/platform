@echo off
rem start hall page (needs HALL_BASE or hall-config.json publicBase, else exits non-zero)
setlocal
for %%I in ("%~dp0..") do set "STAGE=%%~fI"
cd /d "%STAGE%"
if not exist "%STAGE%\out" mkdir "%STAGE%\out"
node "%STAGE%\server\hall.mjs" >> "%STAGE%\out\hall.log" 2>&1
