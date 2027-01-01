<#
.SYNOPSIS
  live-stage 直播 pack 裸机首装（Windows）：铺代码 -> 建运行态目录/配置模板 -> 装依赖 -> 注册 fd-live-* 计划任务 -> 跑 doctor。

.DESCRIPTION
  源 = 仓库里的 live-stage/ 目录（本脚本在其 ops/ 下，默认 -SourceDir 就取上一级）。
  目标 = -StageRoot（默认 D:\live-stage）。幂等：
    - 已有代码（server\server.mjs）默认不再覆盖，只有 -Force 才覆盖铺；
    - 已有计划任务默认跳过，不重建（保留原定义）；
    - config\room.txt / config\python.txt 只在传了参数时写；config\llm.env 只在缺失时写一份 LLM_ENABLED=0 的模板（不碰已有密钥）。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File live-stage\ops\install-live-stage.ps1 -StageRoot D:\live-stage -RoomId 2788600426 -PythonExe C:\Users\me\AppData\Local\Programs\Python\Python38\python.exe

.EXAMPLE
  # 只铺文件、不装依赖、不建任务（干跑/测试根）
  powershell -NoProfile -ExecutionPolicy Bypass -File live-stage\ops\install-live-stage.ps1 -StageRoot D:\live-stage-test -NoTasks -SkipDeps
#>
param(
  [string]$SourceDir = "",
  [string]$StageRoot = "D:\live-stage",
  [string]$RoomId = "",
  [string]$PythonExe = "",
  [string]$TaskPrefix = "fd-live",
  [string]$NpmRegistry = "https://registry.npmmirror.com",
  [string]$PipIndexUrl = "https://pypi.tuna.tsinghua.edu.cn/simple",
  [switch]$SkipDeps,
  [switch]$SkipPip,
  [switch]$NoTasks,
  [switch]$Force
)
$ErrorActionPreference = "Stop"

function Step([string]$msg) { Write-Output ("[install] " + $msg) }

# 跑原生程序并收输出：PS 5.1 在 EAP=Stop 下混 2>&1 可能把 stderr 当终止错误，这里临时降成 Continue
function Invoke-Native([string]$exe, [string[]]$argv, [bool]$dropErr = $false) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    if ($dropErr) { $out = & $exe @argv 2>$null | Out-String } else { $out = & $exe @argv 2>&1 | Out-String }
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prev
  }
  return @{ code = $code; out = $out }
}

# ---------- 0. 前置检查：node + 源 ----------
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Output "INSTALL_FAIL node_not_found（先装 Node.js 18+，PATH 里要有 node）"
  exit 3
}
if (-not $SourceDir) { $SourceDir = Split-Path -Parent $PSScriptRoot }
$srcServer = Join-Path $SourceDir "server\server.mjs"
$srcDoctor = Join-Path $SourceDir "ops\doctor.mjs"
if (-not (Test-Path $srcServer) -or -not (Test-Path $srcDoctor)) {
  Write-Output ("INSTALL_FAIL bad_source " + $SourceDir + "（-SourceDir 应指向仓库 live-stage 目录：需含 server\server.mjs 与 ops\doctor.mjs）")
  exit 2
}
$SourceDir = (Resolve-Path $SourceDir).Path
Step ("source=" + $SourceDir)
Step ("stage=" + $StageRoot + " node=" + $node.Source)

# ---------- 1. 铺代码（分层目录，不含 test/） ----------
New-Item -ItemType Directory -Force $StageRoot | Out-Null
$layers = @("server", "pages", "scripts", "ability", "content", "ops", "work-cards", "fetcher")
$topFiles = @("README.md", "ONBOARD.md", "FLEET-NODE.md")
$haveCode = Test-Path (Join-Path $StageRoot "server\server.mjs")
$copied = "skipped"
if ($haveCode -and -not $Force) {
  Step "code: already installed (skip copy; pass -Force to overwrite code layers)"
} else {
  foreach ($d in $layers) {
    $src = Join-Path $SourceDir $d
    if (Test-Path $src) { Copy-Item -Path $src -Destination $StageRoot -Recurse -Force }
  }
  foreach ($f in $topFiles) {
    $src = Join-Path $SourceDir $f
    if (Test-Path $src) { Copy-Item -Path $src -Destination (Join-Path $StageRoot $f) -Force }
  }
  $copied = "ok"
  Step ("code: copied " + ($layers -join ","))
}

# ---------- 2. 运行态目录 ----------
foreach ($d in @("out", "videos", "cache\tts", "chrome-profile", "config")) {
  New-Item -ItemType Directory -Force (Join-Path $StageRoot $d) | Out-Null
}
Step "runtime dirs: out, videos, cache\tts, chrome-profile, config"

# ---------- 3. 配置 ----------
if ($RoomId) {
  Set-Content -Path (Join-Path $StageRoot "config\room.txt") -Value $RoomId.Trim() -Encoding ASCII -NoNewline
  Step ("config: room.txt = " + $RoomId.Trim())
}
# 找 python：-PythonExe 优先，其次 PATH 里的 python，再其次常见安装目录（%LOCALAPPDATA%\Programs\Python\Python3*\python.exe）
$py = ""
if ($PythonExe) {
  if (Test-Path $PythonExe) { $py = $PythonExe } else { Step ("warn: -PythonExe 不存在: " + $PythonExe) }
}
if (-not $py) {
  $pyFound = Get-Command python -ErrorAction SilentlyContinue
  if ($pyFound) { $py = $pyFound.Source }
}
if (-not $py) {
  $pyDir = Join-Path $env:LOCALAPPDATA "Programs\Python"
  $cands = @(Get-ChildItem $pyDir -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName "python.exe" } | Where-Object { Test-Path $_ })
  if ($cands.Count -gt 0) { $py = $cands[0] }
}
if ($py) {
  Set-Content -Path (Join-Path $StageRoot "config\python.txt") -Value $py -Encoding ASCII -NoNewline
  Step ("config: python.txt = " + $py)
} else {
  Step "config: python not found (fetcher 用不了；传 -PythonExe 指定解释器)"
}
$llmEnv = Join-Path $StageRoot "config\llm.env"
if (-not (Test-Path $llmEnv)) {
  $tpl = @(
    "# live-stage 大模型分派/兜底通道（.env）。填 LLM_BASE_URL / LLM_API_KEY 后把 LLM_ENABLED 改 1；改完不用重启 brain。",
    "# 没填好时：大模型分派直接跳过，退化为「固定语料 + 待补」。",
    "LLM_ENABLED=0",
    "LLM_BASE_URL=",
    "LLM_API_KEY=",
    "LLM_MODEL=deepseek-v4.1-flash",
    "LLM_TIMEOUT_MS=4500"
  ) -join "`r`n"
  Set-Content -Path $llmEnv -Value $tpl -Encoding UTF8
  Step "config: wrote config\llm.env template (LLM_ENABLED=0, 待填)"
} else {
  Step "config: config\llm.env exists (kept)"
}

# ---------- 4. 依赖 ----------
$depsState = "skipped"
if (-not $SkipDeps) {
  # 4a. node 依赖：msedge-tts（配音）、qrcode（入场页二维码）、playwright-core（浏览器场景抓帧）——装在 StageRoot\node_modules，运行期懒加载
  $nodeDir = Split-Path -Parent $node.Source
  $npmCmd = Join-Path $nodeDir "npm.cmd"
  if (-not (Test-Path $npmCmd)) {
    $npmFound = Get-Command npm -ErrorAction SilentlyContinue
    if ($npmFound) { $npmCmd = $npmFound.Source }
  }
  if ($npmCmd -and (Test-Path $npmCmd)) {
    Step ("deps: npm install --prefix " + $StageRoot + " playwright-core msedge-tts qrcode (registry=" + $NpmRegistry + ")")
    $r = Invoke-Native $npmCmd @("install", "--prefix", $StageRoot, "--no-package-lock", "--no-save", "--registry=$NpmRegistry", "playwright-core", "msedge-tts", "qrcode")
    if ($r.code -ne 0) {
      Step ("warn: npm install rc=" + $r.code + " :: " + (($r.out.Trim() -split "`r?`n" | Select-Object -Last 3) -join " | "))
      $depsState = "npm_failed"
    } else {
      $depsState = "npm_ok"
      Step "deps: npm ok (node_modules 已在 StageRoot)"
    }
  } else {
    Step "warn: 找不到 npm（跳过 node 依赖；舞台页能起，但 TTS/二维码/抓帧不可用）"
    $depsState = "npm_missing"
  }

  # 4b. fetcher 的 python 依赖
  if (-not $SkipPip) {
    if ($py -and (Test-Path $py)) {
      $chk = Invoke-Native $py @("-c", "import requests, betterproto, websocket, execjs, py_mini_racer") $true
      if ($chk.code -eq 0) {
        Step "deps: python packages already present"
      } else {
        $req = Join-Path $StageRoot "fetcher\requirements.txt"
        Step ("deps: pip install -r " + $req + " (-i " + $PipIndexUrl + ")")
        $r = Invoke-Native $py @("-m", "pip", "install", "-r", $req, "-i", $PipIndexUrl, "--disable-pip-version-check")
        if ($r.code -ne 0) {
          Step ("warn: pip rc=" + $r.code + " :: " + (($r.out.Trim() -split "`r?`n" | Select-Object -Last 3) -join " | "))
          $depsState = $depsState + "+pip_failed"
        } else {
          $depsState = $depsState + "+pip_ok"
          Step "deps: pip ok"
        }
      }
    } else {
      Step "warn: 找不到 python（跳过 fetcher 依赖；传 -PythonExe 指定解释器）"
      $depsState = $depsState + "+pip_missing"
    }
  }
}

# ---------- 5. 计划任务 fd-live-*（登录用户交互会话，cmd /c <StageRoot>\ops\run-*.bat） ----------
$taskDefs = @(
  @{ suffix = "server";  bat = "run-server.bat" },
  @{ suffix = "board";   bat = "run-board.bat" },
  @{ suffix = "fetcher"; bat = "run-fetcher.bat" },
  @{ suffix = "brain";   bat = "run-brain.bat" }
)
$tasksCreated = 0
$tasksExisting = 0
$tasksFailed = @()
if ($NoTasks) {
  Step "tasks: skipped (-NoTasks)"
} else {
  $who = $env:USERDOMAIN + "\" + $env:USERNAME
  foreach ($t in $taskDefs) {
    $tn = $TaskPrefix + "-" + $t.suffix
    $q = Invoke-Native "schtasks" @("/Query", "/TN", $tn) $true
    if ($q.code -eq 0) {
      $tasksExisting += 1
      Step ("task: " + $tn + " exists (skip)")
      continue
    }
    $batPath = Join-Path $StageRoot ("ops\" + $t.bat)
    $tr = 'cmd.exe /c "' + $batPath + '"'
    $c = Invoke-Native "schtasks" @("/Create", "/TN", $tn, "/TR", $tr, "/SC", "ONLOGON", "/RU", $who, "/IT", "/F")
    if ($c.code -eq 0) {
      $tasksCreated += 1
      Step ("task: " + $tn + " created -> " + $batPath)
    } else {
      $tasksFailed += $tn
      Step ("task: " + $tn + " create FAILED :: " + $c.out.Trim())
    }
  }
}

# ---------- 6. doctor 体检（只报事实，不作为安装失败） ----------
$doctorCode = 0
$doctorPath = Join-Path $StageRoot "ops\doctor.mjs"
if (Test-Path $doctorPath) {
  $oldRoot = $env:LIVE_STAGE_ROOT
  $env:LIVE_STAGE_ROOT = $StageRoot
  try {
    $dr = Invoke-Native $node.Source @($doctorPath)
    $doctorCode = $dr.code
    $docOut = $dr.out
  } finally {
    if ($null -eq $oldRoot) { Remove-Item Env:LIVE_STAGE_ROOT -ErrorAction SilentlyContinue } else { $env:LIVE_STAGE_ROOT = $oldRoot }
  }
  Step ("doctor exit=" + $doctorCode)
  Write-Output $docOut.TrimEnd()
} else {
  Step "doctor: missing ops\doctor.mjs"
}

# ---------- 7. 结论 ----------
$codeOk = Test-Path (Join-Path $StageRoot "server\server.mjs")
if (-not $codeOk -or $tasksFailed.Count -gt 0) {
  Write-Output ("INSTALL_FAIL root=" + $StageRoot + " code=" + $copied + " deps=" + $depsState + " tasks_created=" + $tasksCreated + " tasks_existing=" + $tasksExisting + " tasks_failed=" + ($tasksFailed -join ",") + " doctor_exit=" + $doctorCode)
  exit 1
}
Write-Output ("INSTALL_OK root=" + $StageRoot + " code=" + $copied + " deps=" + $depsState + " tasks_created=" + $tasksCreated + " tasks_existing=" + $tasksExisting + " doctor_exit=" + $doctorCode)
Write-Output ("next: schtasks /Run /TN " + $TaskPrefix + "-server ; 同 -board / -fetcher / -brain；然后 http://127.0.0.1:8787/stage.html 与 http://127.0.0.1:8788/api/state 应 200；填 " + $llmEnv + " 后大脑才有大模型分派/兜底")
exit 0
