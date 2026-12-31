$ErrorActionPreference='SilentlyContinue'
Write-Output "=== meet 进程 ==="
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*meet.mjs*' } | ForEach-Object {
  Write-Output ("pid=" + $_.ProcessId + " start=" + $_.CreationDate + " cmd=" + $_.CommandLine)
}
Write-Output "=== meeting-state.json ==="
$p='D:\live-stage\out\meeting-state.json'
if (Test-Path $p) {
  Write-Output ("mtime=" + (Get-Item $p).LastWriteTime)
  Get-Content $p -Raw
} else { Write-Output "NOT FOUND" }
Write-Output "=== meet 日志（最近 40 行） ==="
Get-ChildItem D:\live-stage\out\*meet*.log | ForEach-Object {
  Write-Output ("--- " + $_.Name + " mtime=" + $_.LastWriteTime)
  Get-Content $_.FullName -Tail 40
}
