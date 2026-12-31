$ErrorActionPreference='SilentlyContinue'
Write-Output "=== answer call in deployed meet.mjs ==="
Select-String -Path D:\live-stage\meet.mjs -Pattern 'answer\(item\.text' | ForEach-Object { "" + $_.LineNumber + ": " + $_.Line.Trim() }
Write-Output "=== mtime ==="
Write-Output ("meet.mjs mtime=" + (Get-Item D:\live-stage\meet.mjs).LastWriteTime)
Write-Output ("intro.mjs mtime=" + (Get-Item D:\live-stage\intro.mjs).LastWriteTime)
Write-Output ("scenes dir=" + (Test-Path D:\live-stage\content\scenes))
Get-ChildItem D:\live-stage\content\scenes | ForEach-Object { Write-Output ("  " + $_.Name + " " + $_.Length) }
Write-Output "=== process ==="
Get-Process -Id 13504 | Select-Object Id,CPU,WorkingSet,StartTime | Format-List
