Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*server.mjs*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Output ("killed " + $_.ProcessId) }
Start-Sleep -Seconds 1
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = 'cmd.exe /c "D:\live-stage\run-server.bat"' } | Out-Null
Start-Sleep -Seconds 2
foreach ($u in @("http://127.0.0.1:8787/stage.html","http://127.0.0.1:8787/ability/stage-present/profiles.json","http://127.0.0.1:8787/ability/stage-present/runtime.js","http://127.0.0.1:8787/layout.json")) {
  try { $r = Invoke-WebRequest -Uri $u -UseBasicParsing -TimeoutSec 5; Write-Output ("OK " + $r.StatusCode + " " + $u + " len=" + $r.Content.Length) } catch { Write-Output ("FAIL " + $u + " " + $_.Exception.Message) }
}
