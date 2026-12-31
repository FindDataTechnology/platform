$ErrorActionPreference='SilentlyContinue'
Write-Output "=== STT wired into meet.mjs? ==="
$hits = Select-String -Path D:\live-stage\meet.mjs -Pattern 'transcribe','meeting-stt','STT'
if ($hits) { $hits | ForEach-Object { "" + $_.LineNumber + ": " + $_.Line.Trim() } } else { Write-Output "NONE - meet.mjs does not consume any STT" }
Write-Output "=== meeting-stt adapter deployed? ==="
Write-Output ("D:\live-stage\ability\meeting-stt\index.mjs = " + (Test-Path 'D:\live-stage\ability\meeting-stt\index.mjs'))
Write-Output "=== agent process ==="
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*meet.mjs*' } | ForEach-Object { Write-Output ("pid=" + $_.ProcessId + " start=" + $_.CreationDate) }
Write-Output "=== state ==="
Get-Content D:\live-stage\out\meeting-state.json -Raw
