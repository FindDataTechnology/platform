# 注册开机自启：登录时拉起中继（幂等，重复跑会覆盖同名任务）
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File D:\live-stage\relay-autostart.ps1'
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'live-stage-hall-relay' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Output "scheduled task live-stage-hall-relay registered"
Get-ScheduledTask -TaskName 'live-stage-hall-relay' | Select-Object TaskName,State | Format-Table -AutoSize
