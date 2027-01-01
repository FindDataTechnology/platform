# Roll the facet CLI *package* (the whole dist/, not just facet.js) onto a
# Windows work node.
#
# Why whole-dist: `facet.js` is only the entry bundle. pg-wire-worker.js,
# pg-sync-worker.js and the json/schema/guide payloads are separate files in
# dist/, resolved at runtime via `new URL("./pg-wire-worker.js", import.meta.url)`.
# Replacing facet.js alone leaves an OLD worker behind running NEW call code -
# exactly the 2026-12-31 incident where the ledger store had a reconnect fix in
# facet.js but the node kept loading a 08:18 worker and stayed stuck on
# "pg connection is closed".
#
# Invoked over SSH from the Mac (see docs/verification/cross-machine-git-delivery.md):
#   ssh <node> "powershell -EncodedCommand <this file, encoded>"
# Note: do NOT prepend `param(...)`; the remote runner passes -EncodedCommand,
# where a param block silently produces no output and does nothing.
#
# Requires: C:/facet/cache/dist-<sha>.tgz already scp'd to the node.

$ErrorActionPreference = 'Stop'
$Sha  = '__SHA__'
$Pkg  = '__PKG__'          # C:/facet/app/node_modules/@finddatatechnology/facet
$Task = '__TASK__'         # scheduled task that runs `facet work up`
$Tar  = "C:/facet/cache/dist-$Sha.tgz"

if (-not (Test-Path $Tar)) { throw "bundle archive missing: $Tar" }

Stop-ScheduledTask -TaskName $Task
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*work up*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 3

if (Test-Path "$Pkg/dist/facet.js") { Copy-Item "$Pkg/dist/facet.js" "$Pkg/dist/facet.js.prev" -Force }
& C:/Windows/System32/tar.exe -xzf $Tar -C $Pkg
if ($LASTEXITCODE -ne 0) { throw "tar failed with $LASTEXITCODE" }

Start-ScheduledTask -TaskName $Task
Start-Sleep -Seconds 22

$entry  = (Get-FileHash "$Pkg/dist/facet.js" -Algorithm SHA256).Hash.ToLower().Substring(0,16)
$worker = (Get-Item "$Pkg/dist/pg-wire-worker.js").LastWriteTime.ToString('HH:mm:ss')
$proc   = (Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*work up*' } | Select-Object -First 1).ProcessId
"TASK=$((Get-ScheduledTask -TaskName $Task).State) SHA=$entry WORKER_MTIME=$worker PROC=$proc"
if ($entry -ne $Sha) { throw "entry sha $entry does not match $Sha" }
