$ErrorActionPreference='Stop'
$src='D:\live-stage\ability\content'
$dst='D:\live-stage\content'
Copy-Item "$src\active.json" "$dst\active.json" -Force
Copy-Item "$src\recipes.json" "$dst\recipes.json" -Force
Copy-Item "$src\schema.json" "$dst\schema.json" -Force
Copy-Item "$src\corpora\live.v1.json" "$dst\corpora\live.v1.json" -Force
Copy-Item "$src\corpora\hall.v1.json" "$dst\corpora\hall.v1.json" -Force
New-Item -ItemType Directory -Force -Path "$dst\scenes" | Out-Null
Copy-Item "$src\scenes\meeting.json" "$dst\scenes\meeting.json" -Force
Copy-Item "$src\scenes\hall.json" "$dst\scenes\hall.json" -Force
Write-Output ("active.json bytes=" + (Get-Item "$dst\active.json").Length)
Write-Output ("active.json first bytes=" + [BitConverter]::ToString([System.IO.File]::ReadAllBytes("$dst\active.json")[0..3]))
