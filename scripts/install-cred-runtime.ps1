<#
在 Windows 机器上装 credential ability 运行时（PowerShell）。

为什么需要它：Windows 节点以前是手工 scp 几个 JS 文件 + 手工 `npm install pg` + 手写一个
wrapper cmd，每台机的 node 路径还不一样——漏一步就只在 push/pull 时炸。这个脚本把那套动作
固定成一条命令，幂等，重复跑只覆盖运行时文件，不动已有 vault 与 master.key。

用法：
  powershell -ExecutionPolicy Bypass -File install-cred-runtime.ps1 -Source C:\facet\cred -NodeId win-laptop-acp -Hosts <本机节点名>,<本机 tailnet 地址>
  powershell ... -File install-cred-runtime.ps1 -Source \\?\C:\repo -NoPg -NoPolicies

参数：
  -Source       含 lib\ 与 facet\cli\ 的目录（仓库根，或已下发的运行时目录）
  -RuntimeDir   运行时落地目录，默认 C:\facet\cred
  -CredDir      凭据目录，默认 $HOME\.facet\credentials
  -NodeId       本机在 fleet 里的节点名（写进 wrapper，push/pull 用它认自己）
  -Hosts        本机负责的主机名/IP（逗号分隔，mirror push 时用来收窄；可空）
  -NoPg         不装 pg（只用本机取用面，不做镜像）
  -NoPolicies   不装策略文件（保留机器上已有授权）
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Source,
  [string]$RuntimeDir = 'C:\facet\cred',
  [string]$CredDir = (Join-Path $HOME '.facet\credentials'),
  [string]$NodeId = '',
  [string]$Hosts = '',
  [switch]$NoPg,
  [switch]$NoPolicies
)

$ErrorActionPreference = 'Stop'
# 经 SSH 远程跑时中文提示会变问号：显式把控制台输出编码切到 UTF-8（失败也不影响安装）。
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$nodeBin = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $nodeBin) { throw '缺 node（>=20）：先装 Node.js，或把本机 node 目录加进 PATH' }
$nodeExe = $nodeBin.Source

$files = @(
  'lib\credential-vault.js',
  'lib\credential-fleet-mirror.js',
  'lib\rbac-decision.js',
  'lib\rbac-conditions.js',
  'facet\cli\cred-commands.mjs'
)

foreach ($rel in $files) {
  $src = Join-Path $Source $rel
  if (-not (Test-Path -LiteralPath $src)) { throw "缺文件：$src" }
  $dst = Join-Path $RuntimeDir $rel
  $dir = Split-Path -Parent $dst
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  # 允许 -Source 就指运行时目录本身（原地补/重装）：同一条路径不能自己拷自己，skip 掉。
  $srcFull = [System.IO.Path]::GetFullPath($src)
  $dstFull = [System.IO.Path]::GetFullPath($dst)
  if ($srcFull -eq $dstFull) { continue }
  Copy-Item -LiteralPath $src -Destination $dst -Force
}

if (-not (Test-Path -LiteralPath $CredDir)) { New-Item -ItemType Directory -Path $CredDir -Force | Out-Null }

if (-not $NoPolicies) {
  $policyDst = Join-Path $CredDir 'policies.json'
  # 已有策略不覆盖：机器上的授权是"已决事实"，装能力不该悄悄重置它。
  if (Test-Path -LiteralPath $policyDst) {
    Write-Host "策略已存在，保留：$policyDst"
  }
  else {
    $policySrc = Join-Path $Source 'config\rbac\credentials.policies.json'
    if (Test-Path -LiteralPath $policySrc) {
      Copy-Item -LiteralPath $policySrc -Destination $policyDst -Force
      Write-Host "策略已装：$policyDst"
    }
    else {
      Write-Host "没有策略源（$policySrc）：本机按引导期 owner 放行"
    }
  }
}

# 镜像要一个 pg 客户端；以前每台机器手工 npm install，忘了就只在 push/pull 时炸。
# 两件事必须一起做，否则"装了 pg 但 CLI 仍报缺"：
#   · CLI 先看 <PG root>\package.json 在不在（wrapper 把 PG root 指到运行时目录）；
#   · 依赖必须真的落在运行时目录里——require.resolve 会向上爬，别的目录里有一份 pg 就会蒙过去。
if (-not $NoPg) {
  $manifest = Join-Path $RuntimeDir 'package.json'
  # 这 4 个 lib 都是 ESM。package.json 缺 "type":"module" 时 node 每次启动都警告
  # MODULE_TYPELESS 并要重新解析一遍；已有 package.json（比如 npm install 生成的）就补字段，不覆盖。
  if (-not (Test-Path -LiteralPath $manifest)) {
    $manifestObj = [ordered]@{ name = 'facet-cred-runtime'; private = $true; type = 'module' }
    Set-Content -LiteralPath $manifest -Value ($manifestObj | ConvertTo-Json) -Encoding ASCII
  }
  else {
    try {
      $manifestJson = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
      if (-not $manifestJson.PSObject.Properties.Match('type').Count) {
        $manifestJson | Add-Member -MemberType NoteProperty -Name type -Value 'module' -Force
        Set-Content -LiteralPath $manifest -Value ($manifestJson | ConvertTo-Json) -Encoding ASCII
      }
    }
    catch { Write-Warning "package.json 读不出来，跳过 type 补齐：$manifest" }
  }
  $pgManifest = Join-Path $RuntimeDir 'node_modules\pg\package.json'
  if (Test-Path -LiteralPath $pgManifest) { Write-Host "pg       already present in $RuntimeDir" }
  elseif (Get-Command npm -ErrorAction SilentlyContinue) {
    Write-Host "pg       installing into $RuntimeDir ..."
    Push-Location $RuntimeDir
    try { & npm install --prefix $RuntimeDir pg@^8 --omit=dev --no-audit --no-fund --loglevel=error | Out-Null }
    finally { Pop-Location }
    if (Test-Path -LiteralPath $pgManifest) { Write-Host 'pg       ok' }
    else { Write-Warning 'pg 装失败：fleet 镜像的 push/pull 会报 CRED_MIRROR_PG_UNAVAILABLE（本机取用不受影响）' }
  }
  else { Write-Warning '本机没有 npm：镜像的 push/pull 会报 CRED_MIRROR_PG_UNAVAILABLE；装上 npm 后重跑本脚本即可' }
}

# 统一入口：固定 node 绝对路径、pg 根目录与节点身份，避免每台机各写一份 cmd。
# 事件包装名与机队既有命名对齐：win-admin→cred-admin、win-laptop-acp→cred-laptop、win-xinru2→cred-xinru2。
$shortName = ($NodeId -replace '^win-', '') -replace '-acp$', ''
$wrapperName = if ($shortName) { "cred-$shortName.cmd" } else { 'cred.cmd' }
$wrapper = Join-Path $RuntimeDir $wrapperName
$lines = @(
  '@echo off',
  'setlocal',
  "set `"FACET_CRED_PG_ROOT=$RuntimeDir`"",
  $(if ($NodeId) { "set `"FACET_NODE_ID=$NodeId`"" } else { 'rem FACET_NODE_ID 未指定：mirror 会退化成按主机名认自己' }),
  "`"$nodeExe`" `"$RuntimeDir\facet\cli\cred-commands.mjs`" %*",
  'exit /b %ERRORLEVEL%'
)
Set-Content -LiteralPath $wrapper -Value ($lines -join "`r`n") -Encoding ASCII

Write-Host "runtime  $RuntimeDir"
Write-Host "vault    $CredDir"
Write-Host "entry    $wrapper"
if ($NodeId) { Write-Host "node id  $NodeId" }
# hosts 不是环境变量：它要登记进库里（node_keys.hosts），否则 push 时收窄不了。
if ($Hosts) { Write-Host "hosts    $Hosts  → 登记：`"$wrapper`" mirror init --hosts `"$Hosts`"" }

& $wrapper doctor
