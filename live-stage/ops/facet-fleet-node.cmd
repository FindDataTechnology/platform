@echo off
rem FACET fleet node (win-admin · space live-stage) — 计划任务 FacetWorkNode 的入口
rem 循环守护：node 进程挂了 5 秒后自动拉起（与旧 work-node.cmd 同款自愈）
set "FACET_WORK_TOOL_ENDPOINT=http://127.0.0.1:8791/mcp"
set "FACET_WORK_TOOL_NAME=live_stage_watch"
set "FACET_WORK_TOOL_CAPABILITIES=live-stage-watch"
set "FACET_WORK_TOOL_TIMEOUT_MS=120000"
cd /d C:\facet
:loop
"C:\Program Files\nodejs\node.exe" "C:\facet\facet-app\node_modules\@finddatatechnology\facet\dist\facet.js" fleet node up --config "C:\facet\fleet.json" >> "C:\facet\logs\fleet-node.log" 2>&1
timeout /t 5 /nobreak >nul
goto loop
