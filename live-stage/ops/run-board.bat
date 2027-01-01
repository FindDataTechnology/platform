@echo off
rem start corpus board (BOARD_PORT default 8788)
setlocal
for %%I in ("%~dp0..") do set "STAGE=%%~fI"
cd /d "%STAGE%"
if not exist "%STAGE%\out" mkdir "%STAGE%\out"
node "%STAGE%\server\board.mjs" >> "%STAGE%\out\board.log" 2>&1
