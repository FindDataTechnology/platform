$ErrorActionPreference='SilentlyContinue'
Write-Output "=== procs ==="
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*hall.mjs*' } | ForEach-Object { Write-Output ("pid=" + $_.ProcessId + " cmd=" + $_.CommandLine) }
Write-Output "=== listeners ==="
Get-NetTCPConnection -LocalPort 8790 -State Listen | ForEach-Object { Write-Output ("port=8790 pid=" + $_.OwningProcess) }
Write-Output "=== hall.mjs dynamic import ==="
Select-String -Path D:\live-stage\hall.mjs -Pattern 'intro-corpus','pathToFileURL' | ForEach-Object { Write-Output ("" + $_.LineNumber + ": " + $_.Line.Trim()) }
Write-Output "=== facade ==="
Write-Output ("facade exists=" + (Test-Path 'D:\live-stage\ability\intro-corpus\index.mjs'))
Write-Output "=== local chat probe ==="
try {
  $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8790/hall/api/chat' -Method POST -ContentType 'application/json' -Body '{"sid":"s_local","text":"你好"}' -TimeoutSec 5
  Write-Output ("chat=" + $r.StatusCode + " " + $r.Content.Substring(0,[Math]::Min(140,$r.Content.Length)))
} catch { Write-Output ("chat_err=" + $_.Exception.Message) }
