$ErrorActionPreference = 'SilentlyContinue'
Write-Output '=== wemeet ==='
Get-ChildItem 'C:\Program Files (x86)\Tencent','C:\Program Files\Tencent' -Directory -ErrorAction SilentlyContinue | ForEach-Object { Write-Output ('  ' + $_.FullName) }
Write-Output '--- wemeet exe ---'
Get-ChildItem 'C:\Program Files (x86)\Tencent','C:\Program Files\Tencent','C:\Users\chengsi\AppData\Local\Tencent' -Recurse -Depth 3 -Filter 'wemeetapp.exe' -ErrorAction SilentlyContinue | Select-Object -First 3 | ForEach-Object { Write-Output ('  ' + $_.FullName) }
Write-Output '--- wemeet running ---'
Get-Process | Where-Object { $_.ProcessName -like '*wemeet*' } | ForEach-Object { Write-Output ('  ' + $_.ProcessName + ' pid=' + $_.Id) }
Write-Output '=== audio devices ==='
Get-CimInstance Win32_SoundDevice | ForEach-Object { Write-Output ('  ' + $_.Name + ' | ' + $_.Status) }
Write-Output '=== files in D:\live-stage that look like keys/config ==='
Get-ChildItem 'D:\live-stage' -File | Where-Object { $_.Name -match 'key|token|secret|env|config' } | ForEach-Object { Write-Output ('  ' + $_.Name + ' ' + $_.Length) }
Write-Output '=== env vars ==='
Get-ChildItem Env: | Where-Object { $_.Name -match 'VOICE|CIYUAN|ASR|TOKEN|API' } | ForEach-Object { Write-Output ('  ' + $_.Name) }
