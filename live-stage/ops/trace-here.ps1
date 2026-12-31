Set-Location D:\live-stage
Write-Output ("cwd=" + (Get-Location).Path)
Write-Output ("here=" + (Resolve-Path '.\intro-corpus\index.mjs' -ErrorAction SilentlyContinue))
Write-Output ("ability=" + (Resolve-Path '.\ability\intro-corpus\index.mjs' -ErrorAction SilentlyContinue))
Write-Output "=== run node directly ==="
node -e "import('file:///D:/live-stage/hall.mjs').then(()=>console.log('LOADED OK')).catch(e=>console.log('LOAD ERR', e.code, e.url, e.message))"
Start-Sleep -Seconds 2
