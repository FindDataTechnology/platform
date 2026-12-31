Select-String -Path D:\live-stage\hall.mjs -Pattern 'const HERE' | ForEach-Object { "" + $_.LineNumber + ": " + $_.Line }
