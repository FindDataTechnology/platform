@echo off
rem start stage server (layered: <StageRoot>\server\server.mjs); STAGE_PORT default 8787
setlocal
for %%I in ("%~dp0..") do set "STAGE=%%~fI"
cd /d "%STAGE%"
if not exist "%STAGE%\out" mkdir "%STAGE%\out"
node "%STAGE%\server\server.mjs" >> "%STAGE%\out\server.log" 2>&1
