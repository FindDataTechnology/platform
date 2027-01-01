# 重启弹幕 fetcher：杀旧 python run_fetcher -> 计划任务 fd-live-fetcher 拉起 -> 打印 pid 与日志尾
$stage = Split-Path -Parent $PSScriptRoot
Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -match 'run_fetcher' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Output ("killed old fetcher " + $_.ProcessId) }
Start-Sleep -Milliseconds 800
schtasks /Run /TN fd-live-fetcher | Out-Null
Start-Sleep -Seconds 4
Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -match 'run_fetcher' } | ForEach-Object { Write-Output ("fetcher pid=" + $_.ProcessId) }
Get-Content (Join-Path $stage "out\fetcher.log") -Encoding UTF8 -Tail 3
