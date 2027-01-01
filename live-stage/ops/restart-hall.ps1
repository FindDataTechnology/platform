# 重启会场入场页：杀旧 node hall.mjs -> 用 <StageRoot>\ops\run-hall.bat 起新的 -> 打印日志尾
$ErrorActionPreference = "Stop"
$stage = Split-Path -Parent $PSScriptRoot
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*hall.mjs*' } | ForEach-Object {
  Write-Output ("kill hall pid " + $_.ProcessId)
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 1
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ('cmd.exe /c "' + $stage + '\ops\run-hall.bat"') }
Write-Output ("spawn rc=" + $r.ReturnValue)
Start-Sleep -Seconds 3
Get-Content (Join-Path $stage "out\hall.log") -Tail 3
