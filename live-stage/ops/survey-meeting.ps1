$ErrorActionPreference='SilentlyContinue'
Write-Output "=== 腾讯会议是否安装 ==="
$w = Get-ChildItem 'C:\Program Files (x86)\Tencent','C:\Program Files\Tencent','C:\Users\chengsi\AppData\Local\Tencent' -Depth 2 -Include *wemeet*,'TencentMeeting*' -ErrorAction SilentlyContinue | Select-Object -First 6 FullName
if ($w) { $w } else { Write-Output "no wemeet folder found" }
Get-Process | Where-Object { $_.ProcessName -like '*wemeet*' -or $_.ProcessName -like '*TencentMeeting*' } | Select-Object ProcessName,Id
Write-Output "=== 虚拟声卡 ==="
Get-CimInstance Win32_SoundDevice | Select-Object Name,Status | Format-Table -AutoSize
Write-Output "=== live-stage 里的 key/base 配置 ==="
Get-ChildItem D:\live-stage -Filter '*.json' | Where-Object { $_.Name -match 'key|env|config|token' } | Select-Object Name
if (Test-Path D:\live-stage\.env) { Get-Content D:\live-stage\.env | ForEach-Object { if ($_ -match 'KEY|TOKEN|BASE') { ($_ -split '=')[0] } } }
Write-Output "=== 环境变量里的 voice/ciyuan ==="
Get-ChildItem Env: | Where-Object { $_.Name -match 'VOICE|CIYUAN|ASR|TOKEN' } | ForEach-Object { $_.Name + "=" + ($_.Value.Substring(0,[Math]::Min(12,$_.Value.Length))) }
