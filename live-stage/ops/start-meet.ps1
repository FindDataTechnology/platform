param([string]$Room = "finddata-xiaoyan-demo1", [string]$Extra = "--post")
$ErrorActionPreference = "Stop"
# 「听」的转写配置放本地（不进仓库、不进命令行）：D:\live-stage\config\stt.env 每行 KEY=VALUE
#   MEETING_STT_URL=https://router.finddatatech.cloud
#   MEETING_STT_TOKEN=...
# 没有这个文件时 meet.mjs 自己会落到 chat-only（状态里写出来，不假装听懂）。
$envFile = "D:\live-stage\config\stt.env"
$runner = "D:\live-stage\out\run-meet.cmd"
if (-not (Test-Path $runner)) { Write-Output "missing $runner"; exit 1 }
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*meet.mjs*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 500
$argline = "cmd /c `"$runner $Room $Extra`""
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $argline; CurrentDirectory = "D:\live-stage" }
"started pid=$($r.ProcessId) ret=$($r.ReturnValue) sttEnv=$(Test-Path $envFile)"
