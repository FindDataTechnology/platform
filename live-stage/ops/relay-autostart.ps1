# 会场反代中继：Windows 127.0.0.1:8790 -> 公网边缘 103.236.89.212:127.0.0.1:8791
# 幂等：已在跑就不重复起。开机由计划任务调用（见 register-relay-task.ps1）。
$ErrorActionPreference = 'SilentlyContinue'
$existing = Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | Where-Object { $_.CommandLine -like '*8791:127.0.0.1:8790*' }
if ($existing) { Write-Output ("relay already running pid=" + ($existing | Select-Object -First 1).ProcessId); exit 0 }
$ssh = 'C:\Program Files\OpenSSH\ssh.exe'
$args = @('-N','-o','StrictHostKeyChecking=no','-o','ServerAliveInterval=30','-o','ServerAliveCountMax=3','-o','ExitOnForwardFailure=yes','-i','C:\Users\chengsi\.ssh\id_rustfs_relay','-R','127.0.0.1:8791:127.0.0.1:8790','root@103.236.89.212')
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ('"' + $ssh + '" ' + ($args -join ' ')) }
Write-Output ("relay spawn rc=" + $r.ReturnValue + " pid=" + $r.ProcessId)
Start-Sleep -Seconds 3
try {
  $id = (Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | Where-Object { $_.CommandLine -like '*8791:127.0.0.1:8790*' } | Select-Object -First 1).ProcessId
  Write-Output ("relay alive pid=" + $id)
} catch { Write-Output "relay NOT alive" }
