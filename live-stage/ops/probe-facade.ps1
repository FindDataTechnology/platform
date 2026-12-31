Write-Output ("D:\live-stage\ability\intro-corpus\index.mjs = " + (Test-Path 'D:\live-stage\ability\intro-corpus\index.mjs'))
Write-Output ("D:\live-stage\intro-corpus\index.mjs = " + (Test-Path 'D:\live-stage\intro-corpus\index.mjs'))
Write-Output ("D:\live-stage\ability\hall.mjs = " + (Test-Path 'D:\live-stage\ability\hall.mjs'))
Write-Output "=== import.meta.url from D:\live-stage\hall.mjs ==="
node -e "import('file:///D:/live-stage/hall.mjs').catch(e=>console.log('ERR',e.code,e.url))"
