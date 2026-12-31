$names = 'Tencent|Meeting|Feishu|Lark|Zoom|Jitsi|Teams|DingTalk|Wemeet|Voov|飞书|腾讯会议'
$roots = @("$env:ProgramFiles", "${env:ProgramFiles(x86)}", "$env:LOCALAPPDATA\Programs")
foreach ($r in $roots) {
  if (Test-Path $r) {
    Get-ChildItem $r -ErrorAction SilentlyContinue | Where-Object { $_.Name -match $names } | ForEach-Object { Write-Output ("DIR " + $_.FullName) }
  }
}
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'wemeet|TencentMeeting|Feishu|Lark|Zoom|jitsi|DingTalk' } | ForEach-Object { Write-Output ("PROC " + $_.ProcessName) }
Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs","$env:ProgramData\Microsoft\Windows\Start Menu\Programs" -Recurse -ErrorAction SilentlyContinue -Include *.lnk | Where-Object { $_.Name -match $names } | ForEach-Object { Write-Output ("LNK " + $_.FullName) }
Write-Output ("NODE " + (node -v))
try { Write-Output ("DOCKER " + (docker --version)) } catch { Write-Output "DOCKER none" }
