$ErrorActionPreference = 'Stop'
$src = 'D:\live-stage\ability-staging'
$dst = 'D:\live-stage'
Copy-Item "$src\hall.mjs" "$dst\hall.mjs" -Force
Copy-Item "$src\meet.mjs" "$dst\meet.mjs" -Force
Copy-Item "$src\intro.mjs" "$dst\intro.mjs" -Force
Copy-Item "$src\tts.mjs" "$dst\tts.mjs" -Force
$ability = Join-Path $dst 'ability'
New-Item -ItemType Directory -Force -Path (Join-Path $ability 'intro-corpus') | Out-Null
Copy-Item "$src\index.mjs" (Join-Path $ability 'intro-corpus\index.mjs') -Force
New-Item -ItemType Directory -Force -Path "$dst\content\scenes" | Out-Null
Copy-Item "$ability\content\scenes\meeting.json" "$dst\content\scenes\meeting.json" -Force
Copy-Item "$ability\content\scenes\hall.json" "$dst\content\scenes\hall.json" -Force
$active = Get-Content "$dst\content\active.json" -Raw | ConvertFrom-Json
$active | Add-Member -NotePropertyName meeting -NotePropertyValue 'live.v1.json' -Force
[System.IO.File]::WriteAllText("$dst\content\active.json", ($active | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
Write-Output "deployed; scene files:"
Get-ChildItem "$dst\content\scenes" | Select-Object Name,Length
Write-Output ("facade=" + (Test-Path (Join-Path $ability 'intro-corpus\index.mjs')))
