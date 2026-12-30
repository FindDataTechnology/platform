<#
.SYNOPSIS
    把一台 Windows 机器接成 facet work 常驻执行节点（真 ACP 执行面）。

.DESCRIPTION
    复现 2026-12-30 在 windows-admin（tailnet 主机，地址见内部节点表）上实测通过的注册路径，五步：
      1. 校验前置：node.exe、Git Bash、doubao CLI 版本与登录态、facet dist 存在
      2. 生成 <Root>\acp-spec.json（全部正斜杠，且不写 "env" 键）
      3. 生成启动器：有 Git Bash 时 start-node.sh，否则 start-node.cmd（纯 cmd，不需要 bash）；
         两种都配 <Root>\node-run.cmd 供计划任务调用
      4. 注册计划任务，动作为 conhost.exe --headless <node-run.cmd>（提供控制台）
      5. 启动并在账本 work nodes 里核对节点为 online

    已验证的失败路径（不要绕开 conhost 包装重试）：
      · nohup / 脱离会话 / 裸计划任务 → doubao.exe 以 0xC0000142（STATUS_DLL_INIT_FAILED）秒退
      · acp-spec 写 "env":{} → 子进程环境被替换，同样 0xC0000142
      · acp-spec 路径含反斜杠 → JSON 转义被 shell 吞，解析失败

.PARAMETER Store
    PG work 账本 URL，例如 postgres://fleetwork:***@<pg-host>:5432/facet_work?schema=fleet

.PARAMETER NodeId
    节点 id，写进账本的节点名（如 win-admin）。

.PARAMETER Root
    节点工作目录，同时作为 projects 注册里的仓库路径。

.PARAMETER Projects
    项目注册，JSON 形态 id→path，例如 '{"facet":"C:/facet/root"}'。
    ⚠ 这是项目级过滤：带 requires.project 的卡只会被注册了该 project 的节点领走；
      不注册时节点永远匹配不上，卡会一直停在 pending。没有项目级卡时才可省略。

.PARAMETER GitDelivery
    交付准备开关，默认 '0'（关闭）。启动器里**总是**显式写 FACET_WORK_GIT_DELIVERY，
    不让机器/用户级的同名环境变量漏进节点进程：
      2026-12-31 实测 win-xinru2 上残留用户级 FACET_WORK_GIT_DELIVERY=1，节点启动器没写这个变量，
      于是继承进来，每张卡在跑 harness 之前就去 fetch origin main；项目目录是 bootstrap 就地
      git init 的（没有 origin），直接 GIT_FETCH_FAILED → 卡片 predicate_failed，ACP 没机会启动。
    只有在项目目录确实是共享 origin 的克隆、且希望节点提交交付分支时才传 '1'。

.PARAMETER GitRemote
    配合 -GitDelivery 1：交付远端名（默认 origin）。写了就一并写进启动器。

.PARAMETER GitBaseRef
    配合 -GitDelivery 1：交付基线分支（默认 main）。写了就一并写进启动器。

.EXAMPLE
    .\bootstrap-facet-node.ps1 `
        -Store 'postgres://fleetwork:***@<pg-host>:5432/facet_work?schema=fleet' `
        -NodeId win-admin `
        -Root C:/facet/root `
        -Projects '{"facet":"C:/facet/root"}' `
        -Capabilities windows,lean,ngspice,doubao-acp `
        -FacetDist C:/facet/app/node_modules/@finddatatechnology/facet/dist/facet.js

.EXAMPLE
    .\bootstrap-facet-node.ps1 -NodeId win-admin -Root C:/facet/root -Uninstall
#>
[CmdletBinding()]
param(
    [string]$Store,
    [Parameter(Mandatory = $true)][string]$NodeId,
    [string]$Root = 'C:/facet/root',
    [string]$Space = 'tide',
    [string[]]$Capabilities = @('windows', 'doubao-acp'),
    [string]$Projects = '',
    [string]$FacetDist = 'C:/facet/app/node_modules/@finddatatechnology/facet/dist/facet.js',
    [string]$AcpCommand = '',
    [string[]]$AcpArgs = @("acp","serve"),
    [string]$Harness = 'doubao-acp',
    [string]$BashPath = '',
    [int]$IntervalMs = 5000,
    [string]$TaskName = 'facetwork',
    [int]$VerifyWaitSec = 25,
    [switch]$SkipStart,
    [switch]$NoGitInit,
    [ValidateSet('0', '1')][string]$GitDelivery = '0',
    [string]$GitRemote = '',
    [string]$GitBaseRef = '',
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

function Step([string]$m) { Write-Host ("[bootstrap] " + $m) }
function Warn([string]$m) { Write-Host ("[bootstrap] WARN  " + $m) -ForegroundColor Yellow }
function Die([string]$m) { Write-Host ("[bootstrap] FATAL " + $m) -ForegroundColor Red; exit 1 }
function ToForward([string]$p) { if (-not $p) { return $p }; return ($p -replace '\\', '/') }

function ToMsys([string]$winPath) {
    # C:/a/b -> /c/a/b
    $p = ToForward $winPath
    if ($p -match '^([A-Za-z]):/(.*)$') { return ('/' + $matches[1].ToLower() + '/' + $matches[2]) }
    return $p
}

function WriteFileNoBom([string]$path, [string]$text) {
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($path, $text, $enc)
}

$Root = ToForward $Root
$FacetDist = ToForward $FacetDist
$LogPath = ToForward ($Root.TrimEnd('/') + '/work-up.log')
$SpecPath = ToForward ($Root.TrimEnd('/') + '/acp-spec.json')
$ShPath = ToForward ($Root.TrimEnd('/') + '/start-node.sh')
$CmdLauncherPath = ToForward ($Root.TrimEnd('/') + '/start-node.cmd')
$CmdPath = ToForward ($Root.TrimEnd('/') + '/node-run.cmd')

# ---------------------------------------------------------------- 卸载 / 停机
if ($Uninstall) {
    Step "删除计划任务 $TaskName"
    & schtasks /delete /tn $TaskName /f 2>&1 | Out-Null
    Step "结束遗留的 work up 进程"
    $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'facet\.js' -and $_.CommandLine -match 'work up' }
    foreach ($p in $procs) {
        Write-Host ("  kill pid=" + $p.ProcessId)
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Step "已停止（磁盘上的 start-node.sh / node-run.cmd 保留，供排查）"
    exit 0
}

if (-not $Store) { Die "-Store 必填" }
if (-not $Projects) {
    Warn "未指定 -Projects：本节点将无法领取带 requires.project 的卡（会永久 pending）。"
}

# ---------------------------------------------------------------- 1. 前置校验
Step "1/5 前置校验"

$nodeExe = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $nodeExe) {
    $fallback = 'C:\Program Files\nodejs\node.exe'
    if (Test-Path $fallback) { $nodeExe = Get-Item $fallback }
}
if (-not $nodeExe) { Die "找不到 node.exe；先装 Node.js 20+ 并确保在 PATH 里" }
$nodeBinary = if ($nodeExe.Source) { $nodeExe.Source } else { $nodeExe.FullName }
$nodeVersion = (& node --version).Trim()
$nodeMajor = [int]($nodeVersion.TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 20) { Die "node $nodeVersion 过旧，facet work 需要 >= 20" }
Write-Host ("  node " + $nodeVersion)

$bashPath = $BashPath
if (-not $bashPath) {
    foreach ($cand in @(
        'C:\Program Files\Git\usr\bin\bash.exe',
        'C:\Program Files\Git\bin\bash.exe',
        'C:\Program Files (x86)\Git\usr\bin\bash.exe',
        'C:\facet\git\usr\bin\bash.exe',
        'C:\facet\git\bin\bash.exe'
    )) { if (Test-Path $cand) { $bashPath = $cand; break } }
}
$useBash = [bool]($bashPath -and (Test-Path $bashPath))
if ($useBash) { Write-Host "  bash $bashPath" } else { Write-Host "  未找到 Git Bash，改用纯 cmd 启动器（不需要 bash）" }

# git 可用性：work up 在领取卡片前会做交付准备（分支/提交），cwd 与项目目录必须是 git 工作树，
# 否则卡片会以 NOT_GIT_REPOSITORY 直接 predicate_failed。PortableGit 只有 cmd 部分时也不在 PATH 里，
# 这里把它补到 PATH 并记下来，稍后写进启动器。
$gitCmdDir = ''
$gitOnPath = Get-Command git -ErrorAction SilentlyContinue
if ($gitOnPath) {
    $gitCmdDir = Split-Path ($gitOnPath.Source) -Parent
} else {
    foreach ($cand in @('C:\facet\git\cmd', 'C:\Program Files\Git\cmd', 'C:\Program Files (x86)\Git\cmd')) {
        if (Test-Path (Join-Path $cand 'git.exe')) { $gitCmdDir = $cand; break }
    }
}
if ($gitCmdDir) {
    $env:PATH = $gitCmdDir + ';' + $env:PATH
    Write-Host ("  git " + $gitCmdDir)
} else {
    Warn "找不到 git.exe：节点无法做交付准备，所有 harness 卡都会 NOT_GIT_REPOSITORY 失败。先装 Git 或指定 PortableGit。"
}

# 目录不存在时脚本自己建（早期版本要手工 mkdir，否则第 2 步写 acp-spec.json 直接抛异常）
if (-not (Test-Path $Root)) {
    New-Item -ItemType Directory -Path $Root -Force | Out-Null
    Write-Host ("  mkdir " + $Root)
}

# 记录每个项目目录的 git 状态，非仓库时按 -NoGitInit 决定是否就地初始化
$projectPaths = @()
if ($Projects) {
    try {
        $obj = $Projects | ConvertFrom-Json
        foreach ($prop in $obj.PSObject.Properties) { $projectPaths += [string]$prop.Value }
    } catch {
        Warn "-Projects 不是合法 JSON：$Projects"
    }
}
$gitTargets = @($Root) + $projectPaths
# git 在“不是仓库”时会往 stderr 写 fatal；$ErrorActionPreference='Stop' 会把 NativeCommandError
# 当成终止错误直接杀掉脚本（和 schtasks 那处同一个坑），所以这一段临时降级。
$savedEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
foreach ($tp in ($gitTargets | Select-Object -Unique)) {
    $win = $tp -replace '/', '\'
    if (-not (Test-Path $win)) {
        New-Item -ItemType Directory -Path $win -Force | Out-Null
        Write-Host ("  mkdir " + $tp)
    }
    $inside = $false
    if ($gitCmdDir) {
        $out = (& (Join-Path $gitCmdDir 'git.exe') -C $win rev-parse --is-inside-work-tree 2>&1) | Out-String
        $inside = ($out -match 'true')
    }
    if (-not $inside) {
        if ($NoGitInit) {
            Warn ("不是 git 工作树（且指定了 -NoGitInit）：" + $tp + " → 该目录上的卡片会 NOT_GIT_REPOSITORY 失败")
        } else {
            Warn ("不是 git 工作树，就地初始化：" + $tp)
            & (Join-Path $gitCmdDir 'git.exe') -C $win init -q 2>&1 | Out-Null
            & (Join-Path $gitCmdDir 'git.exe') -C $win add -A 2>&1 | Out-Null
            & (Join-Path $gitCmdDir 'git.exe') -C $win -c user.name='facet-bootstrap' -c user.email='facet@local' commit -q -m 'bootstrap: node work tree' 2>&1 | Out-Null
            $inside2 = ((& (Join-Path $gitCmdDir 'git.exe') -C $win rev-parse --is-inside-work-tree 2>&1) | Out-String)
            if ($inside2 -notmatch 'true') { Warn ("初始化后仍不是 git 工作树：" + $tp) }
        }
    }
}
$ErrorActionPreference = $savedEap

# 交付准备要 fetch <远端> <基线分支>；就地 git init 出来的目录没有远端，
# 打开交付就必然 GIT_FETCH_FAILED（卡片还没跑 harness 就判死）。这里提前说清楚。
# 同样要临时降级 ErrorActionPreference：没有远端时 git 往 stderr 写
# "error: No such remote 'origin'"，Stop 模式下会直接把脚本杀掉（2026-12-31 实测踩到，
# BOOTSTRAP_EXIT=1 且停在 1/5，启动器还是旧的）。
if ($GitDelivery -eq '1') {
    $remoteName = if ($GitRemote) { $GitRemote } else { 'origin' }
    $savedEap2 = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        foreach ($tp in ($gitTargets | Select-Object -Unique)) {
            $win = $tp -replace '/', '\'
            if (-not $gitCmdDir) { break }
            $url = (& (Join-Path $gitCmdDir 'git.exe') -C $win remote get-url $remoteName 2>&1) | Out-String
            $rc = $LASTEXITCODE
            if ($rc -ne 0 -or -not $url.Trim()) {
                Warn ("打开了交付准备，但 " + $tp + " 没有远端 '" + $remoteName + "'：卡片会在 harness 之前 GIT_FETCH_FAILED。" +
                    " 先 git remote add " + $remoteName + " <url> 再跑节点，或改回 -GitDelivery 0。")
            }
        }
    } finally {
        $ErrorActionPreference = $savedEap2
    }
}


if (-not (Test-Path $FacetDist)) { Die "找不到 facet dist：$FacetDist（先备好完整 node_modules）" }
Write-Host "  facet $FacetDist"

if (-not $AcpCommand) {
    $cand = Join-Path $env:LOCALAPPDATA 'doubao_cli\app\current\doubao.exe'
    if (Test-Path $cand) { $AcpCommand = $cand }
}
if (-not $AcpCommand) { Die "未指定 -AcpCommand，且默认位置没有 doubao.exe" }
$AcpCommand = ToForward $AcpCommand
if (-not (Test-Path $AcpCommand)) { Die "找不到 doubao.exe：$AcpCommand" }
$acpVersion = (& $AcpCommand --version) 2>&1 | Out-String
Write-Host ("  doubao " + $acpVersion.Trim())

$authStatus = (& $AcpCommand auth status) 2>&1 | Out-String
if ($authStatus -match 'login_required|not logged in|未登录') {
    Warn "CLI 当前未登录：交互会话里执行 `doubao login --qr=png` 扫码后再跑本脚本。"
    Warn "（ssh 会话里跑 login 会因 DPAPI 写失败报 auth_unavailable；需在 RDP 桌面会话里做）"
} else {
    Write-Host "  auth ok"
}

# ---------------------------------------------------------------- 2. ACP 规格
Step "2/5 生成 acp-spec.json（正斜杠、无 env 键）"
# 手工拼 JSON：PS 5.1 的 ConvertTo-Json 会把哈希表里的数组写成 {"value":…,"Count":…}
$argsJson = ($AcpArgs | ForEach-Object { '"' + ([string]$_ -replace '\\', '/') + '"' }) -join ','
$specJson = '{"command":"' + $AcpCommand + '","args":[' + $argsJson + '],"cwd":"' + $Root + '","harness":"' + $Harness + '"}'
if ($specJson -match '"env"') { Die "规格里不允许出现 env 键（会替换子进程环境 → 0xC0000142）" }
if ($specJson -match '\\\\') { Die "规格里仍有反斜杠，需全部改成正斜杠" }
WriteFileNoBom $SpecPath $specJson
Write-Host ("  " + $specJson)

# ---------------------------------------------------------------- 3. 启动脚本
if ($useBash) {
    Step "3/5 生成 start-node.sh 与 node-run.cmd"
    $shLines = @(
        '#!/bin/bash'
        '# 由 scripts/bootstrap-facet-node.ps1 生成，勿手改；改参数请重跑脚本'
        'set -eu'
    )
    if ($gitCmdDir) { $shLines += ('export PATH="' + (ToMsys ($gitCmdDir -replace '\\', '/')) + ':$PATH"') }
    $shLines += @(
        ('export FACET_WORK_STORE_URL="' + $Store + '"')
        ('export FACET_WORK_NODE="' + $NodeId + '"')
        ('export FACET_WORK_CAPABILITIES="' + ($Capabilities -join ',') + '"')
        ('export FACET_WORK_PROJECTS=' + "'" + $Projects + "'")
        ('export FACET_WORK_ACP_SPEC="$(cat ' + (ToMsys $SpecPath) + ')"')
        ('# 交付准备开关显式钉住：防止机器/用户级同名变量漏进节点进程')
        ('export FACET_WORK_GIT_DELIVERY="' + $GitDelivery + '"')
    )
    if ($GitRemote) { $shLines += ('export FACET_WORK_GIT_REMOTE="' + $GitRemote + '"') }
    if ($GitBaseRef) { $shLines += ('export FACET_WORK_GIT_BASE_REF="' + $GitBaseRef + '"') }
    $shLines += @(
        ('cd "' + (ToMsys $Root) + '"')
        ('exec "' + (ToMsys $nodeBinary) + '" "' + (ToMsys $FacetDist) + '" work up --space ' + $Space + ' --interval-ms ' + $IntervalMs)
    )
    WriteFileNoBom $ShPath (($shLines -join "`n") + "`n")

    $cmdLines = @(
        '@echo off'
        ('"' + $bashPath + '" -lc "' + (ToMsys $ShPath) + '" >> "' + $LogPath + '" 2>&1')
    )
    WriteFileNoBom $CmdPath (($cmdLines -join "`r`n") + "`r`n")
    Write-Host "  $ShPath"
    Write-Host "  $CmdPath"
} else {
    # 没有 Git Bash 的机器（例如只备了 PortableGit 的 cmd 部分）：用纯 cmd 启动器，
    # 环境变量直接用 set 注入。ACP 规格里不会有 & | < > % 之类的 cmd 元字符，
    # set "K=V" 的引号只包壳、不进值，所以 JSON 原样就能传进去。
    Step "3/5 生成 start-node.cmd（无 bash 变体）与 node-run.cmd"
    $cmdLines = @(
        '@echo off'
        'rem 由 scripts/bootstrap-facet-node.ps1 生成（无 bash 变体），勿手改；改参数请重跑脚本'
        'setlocal'
    )
    if ($gitCmdDir) { $cmdLines += ('set "PATH=' + ($gitCmdDir -replace '/', '\') + ';%PATH%"') }
    $cmdLines += @(
        ('set "FACET_WORK_STORE_URL=' + $Store + '"')
        ('set "FACET_WORK_NODE=' + $NodeId + '"')
        ('set "FACET_WORK_CAPABILITIES=' + ($Capabilities -join ',') + '"')
        ('set "FACET_WORK_PROJECTS=' + $Projects + '"')
        ('set "FACET_WORK_ACP_SPEC=' + $specJson + '"')
        ('rem 交付准备开关显式钉住：防止机器/用户级同名变量漏进节点进程')
        ('set "FACET_WORK_GIT_DELIVERY=' + $GitDelivery + '"')
    )
    if ($GitRemote) { $cmdLines += ('set "FACET_WORK_GIT_REMOTE=' + $GitRemote + '"') }
    if ($GitBaseRef) { $cmdLines += ('set "FACET_WORK_GIT_BASE_REF=' + $GitBaseRef + '"') }
    $cmdLines += @(
        ('cd /d "' + ($Root -replace '/', '\') + '"')
        ('"' + $nodeBinary + '" "' + ($FacetDist -replace '/', '\') + '" work up --space ' + $Space + ' --interval-ms ' + $IntervalMs)
    )
    WriteFileNoBom $CmdLauncherPath (($cmdLines -join "`r`n") + "`r`n")

    $runLines = @(
        '@echo off'
        ('call "' + ($CmdLauncherPath -replace '/', '\') + '" >> "' + $LogPath + '" 2>&1')
    )
    WriteFileNoBom $CmdPath (($runLines -join "`r`n") + "`r`n")
    Write-Host "  $CmdLauncherPath"
    Write-Host "  $CmdPath"
}

if ($SkipStart) { Step "已按要求 -SkipStart，跳过启动与核对"; exit 0 }

# ---------------------------------------------------------------- 4. 常驻注册
Step "4/5 注册计划任务（conhost --headless 保活）"
Step "  先清掉已存在的 work up 进程（删任务不会杀进程，双进程会抢同一份租约）"
$stale = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -match 'facet\.js' -and $_.CommandLine -match 'work up' }
foreach ($p in $stale) {
    Write-Host ("  kill pid=" + $p.ProcessId)
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 2
# schtasks 在任务不存在/已停止时会往 stderr 写中文提示；$ErrorActionPreference='Stop'
# 会把它当 NativeCommandError 直接终止脚本（首次装机就必然踩到），所以这一段临时降级。
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
& schtasks /delete /tn $TaskName /f 2>&1 | Out-Null
$action = 'C:\Windows\System32\conhost.exe --headless ' + $CmdPath
$create = & schtasks /create /tn $TaskName /tr $action /sc onlogon /rl HIGHEST /it /f 2>&1 | Out-String
$createRc = $LASTEXITCODE
Write-Host ("  " + $create.Trim())
& schtasks /run /tn $TaskName 2>&1 | Out-Null
$ErrorActionPreference = $prevEap
if ($createRc -ne 0) { Die "schtasks /create 失败（/it 需要交互用户登录会话）" }

# ---------------------------------------------------------------- 5. 核对
Step ("5/5 等待 ${VerifyWaitSec}s 后在账本核对节点状态")
Start-Sleep -Seconds $VerifyWaitSec
$fresh = $false
if (Test-Path $LogPath) {
    $tail = Get-Content $LogPath -Tail 40 -ErrorAction SilentlyContinue
    $lastTick = $tail | Where-Object { $_ -match '"event":"tick"' } | Select-Object -Last 1
    if ($lastTick) {
        $atText = ([regex]::Match($lastTick, '"at":"([^"]+)"')).Groups[1].Value
        if ($atText) {
            $age = [math]::Round(((Get-Date).ToUniversalTime() - ([datetime]$atText).ToUniversalTime()).TotalSeconds)
            Write-Host ("  last tick " + $age + "s ago")
            if ($age -le 30) { $fresh = $true }
        }
    }
    if (-not $fresh) { Warn "日志里没有 30s 内的 tick，节点可能没起来（先确认 doubao 已登录、计划任务在交互会话里）" }
} else { Warn "日志未生成：$LogPath" }
if (-not $fresh) { Write-Host $tail }

$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
    $jsonOut = (& node $FacetDist work nodes --store $Store --space $Space --json) 2>&1 | Out-String
} finally { $ErrorActionPreference = $prevEap }
$line = ($jsonOut -split "`n" | Where-Object { $_.TrimStart().StartsWith('{') } | Select-Object -Last 1)
if (-not $line) { Warn "未能解析 work nodes 输出"; Write-Host $jsonOut; exit 1 }
$parsed = $line | ConvertFrom-Json
$me = $parsed.nodes | Where-Object { $_.nodeId -eq $NodeId }
if (-not $me) { Warn "账本里没有节点 $NodeId —— 注册未生效"; exit 1 }
Write-Host ("  node=" + $me.nodeId + " status=" + $me.status + " caps=" + ($me.capabilities -join ',') + " projects=[" + ($me.projects -join ',') + "]")
if ($me.status -ne 'online') { Warn "节点状态为 $($me.status)，心跳未持续"; exit 1 }
Step "完成：节点已 online。派单示例见 docs/verification/cross-machine-evidence.md"
