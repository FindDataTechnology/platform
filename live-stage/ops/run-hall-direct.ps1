$ErrorActionPreference='Continue'
Set-Location D:\live-stage
node D:\live-stage\hall.mjs 2>&1 | Select-Object -First 20
