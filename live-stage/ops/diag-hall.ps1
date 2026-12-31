$ErrorActionPreference = 'SilentlyContinue'
Write-Output "=== node procs ==="
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object {
  Write-Output ("pid=" + $_.ProcessId + " cmd=" + $_.CommandLine)
}
Write-Output "=== listeners ==="
Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -ge 8780 -and $_.LocalPort -le 8800 } | ForEach-Object {
  Write-Output ("port=" + $_.LocalPort + " pid=" + $_.OwningProcess)
}
Write-Output "=== hall probe ==="
try {
  $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:8790/hall/join" -TimeoutSec 5
  Write-Output ("hall_status=" + $r.StatusCode)
} catch {
  Write-Output ("hall_err=" + $_.Exception.Message)
}
