$ErrorActionPreference='SilentlyContinue'
Write-Output "=== hall.log tail ==="
Get-Content D:\live-stage\out\hall.log -Tail 25
Write-Output "=== mtimes ==="
Write-Output ("hall.mjs  " + (Get-Item D:\live-stage\hall.mjs).LastWriteTime)
Write-Output ("hall-config.json " + (Get-Item D:\live-stage\hall-config.json).LastWriteTime)
Write-Output "=== hall.mjs markers ==="
Select-String -Path D:\live-stage\hall.mjs -Pattern 'resolveHallBase','HALL_BASE','api/leads','contact_required' | ForEach-Object { "" + $_.LineNumber + ": " + $_.Line.Trim() }
