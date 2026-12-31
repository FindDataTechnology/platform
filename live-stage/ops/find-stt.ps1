Write-Output ("MEETING_STT_URL env=" + $env:MEETING_STT_URL)
Write-Output "=== 本机有没有 ASR 服务在听 ==="
Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 9000,9001,9100,8090,8091,8080,5000,7000,8000 } | ForEach-Object { Write-Output ("port=" + $_.LocalPort) }
Write-Output "=== 目录里有没有 whisper/asr 相关 ==="
Get-ChildItem D:\live-stage -Recurse -Depth 2 -Include *whisper*,*asr*,*stt* -ErrorAction SilentlyContinue | Select-Object -First 10 FullName
