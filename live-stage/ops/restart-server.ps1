# 重启舞台页服务（分层布局）：杀旧 node server.mjs -> 计划任务 fd-live-server 拉起 -> 探活四个静态资源
$stage = Split-Path -Parent $PSScriptRoot
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*server.mjs*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Output ("killed " + $_.ProcessId) }
Start-Sleep -Seconds 1
schtasks /Run /TN fd-live-server | Out-Null
Start-Sleep -Seconds 2
foreach ($u in @("http://127.0.0.1:8787/stage.html","http://127.0.0.1:8787/ability/stage-present/profiles.json","http://127.0.0.1:8787/ability/stage-present/runtime.js","http://127.0.0.1:8787/layout.json")) {
  try { $r = Invoke-WebRequest -Uri $u -UseBasicParsing -TimeoutSec 5; Write-Output ("OK " + $r.StatusCode + " " + $u + " len=" + $r.Content.Length) } catch { Write-Output ("FAIL " + $u + " " + $_.Exception.Message) }
}
