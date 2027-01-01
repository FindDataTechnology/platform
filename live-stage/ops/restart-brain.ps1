# 重启大脑（弹幕 -> 讲解 -> 导演）：杀旧 node brain.mjs -> 计划任务 fd-live-brain 在交互会话拉起（声音才出得来）-> 打印 pid/会话与日志尾
$stage = Split-Path -Parent $PSScriptRoot
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*brain.mjs*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Output ("killed old brain " + $_.ProcessId) }
Start-Sleep -Milliseconds 800
schtasks /Run /TN fd-live-brain | Out-Null
Start-Sleep -Seconds 3
$n = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*brain.mjs*" }
foreach ($x in $n) { $g = Get-Process -Id $x.ProcessId; Write-Output ("brain pid=" + $x.ProcessId + " session=" + $g.SessionId) }
Get-Content (Join-Path $stage "out\brain.log") -Encoding UTF8 -Tail 3
