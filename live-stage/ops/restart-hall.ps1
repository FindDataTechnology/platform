$ErrorActionPreference = "Stop"
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*hall.mjs*' } | ForEach-Object {
  Write-Output ("kill hall pid " + $_.ProcessId)
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 1
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'cmd.exe /c "D:\live-stage\run-hall.bat"' }
Write-Output ("spawn rc=" + $r.ReturnValue)
Start-Sleep -Seconds 3
Get-Content "D:\live-stage\out\hall.log" -Tail 3
