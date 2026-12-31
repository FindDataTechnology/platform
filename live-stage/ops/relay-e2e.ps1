# 中继韧性实测：杀掉现有中继，走计划任务同款入口拉起，再从公网边缘验证
$ErrorActionPreference = 'SilentlyContinue'
Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | Where-Object { $_.CommandLine -like '*8791:127.0.0.1:8790*' } | ForEach-Object {
  Write-Output ("stopping relay pid=" + $_.ProcessId)
  Stop-Process -Id $_.ProcessId -Force
}
Start-Sleep -Seconds 2
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\live-stage\relay-autostart.ps1
Start-Sleep -Seconds 4
Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | Where-Object { $_.CommandLine -like '*8791:127.0.0.1:8790*' } | ForEach-Object {
  Write-Output ("relay now pid=" + $_.ProcessId)
}
