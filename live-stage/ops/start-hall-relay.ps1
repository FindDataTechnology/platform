$ErrorActionPreference = "Stop"
$relayKey = "C:\Users\chengsi\.ssh\id_rustfs_relay"
Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | Where-Object { $_.CommandLine -like '*8791:127.0.0.1:8790*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1
$cmd = 'ssh.exe -N -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -i ' + $relayKey + ' -R 127.0.0.1:8791:127.0.0.1:8790 root@103.236.89.212'
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd }
Write-Output ("relay spawn rc=" + $r.ReturnValue)
