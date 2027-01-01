@echo off
rem FACET fleet node (win-admin · space live-stage) — 计划任务 FacetWorkNode 的入口
set "FACET_WORK_TOOL_ENDPOINT=http://127.0.0.1:8791/mcp"
set "FACET_WORK_TOOL_NAME=live_stage_watch"
set "FACET_WORK_TOOL_CAPABILITIES=live-stage-watch"
set "FACET_WORK_TOOL_TIMEOUT_MS=120000"
cd /d C:\facet
"C:\Program Files\nodejs\node.exe" "C:\facet\facet-app\node_modules\@finddatatechnology\facet\dist\facet.js" fleet node up --config "C:\facet\fleet.json" >> "C:\facet\logs\fleet-node.log" 2>&1
