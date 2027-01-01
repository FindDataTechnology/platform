# ── Windows 节点代理安装（openspec: establish-tide-ops-capability, tasks 6.x）─────
#
# 代理是"只出站"的：不监听端口、不接受入站连接，一切由机器主动上报。采集面与
# POSIX 一致（volumes / services / heartbeat），不采环境变量、凭据、用户文档。
#
# 用法（在目标 Windows 机器上，管理员 PowerShell）：
#   .\ops-agent-windows.ps1 -Url http://<平台地址>:8787 -JoinToken jt_xxx
#   之后每分钟由计划任务跑一次 once；凭证到期前 2h 自动轮换，撤登记后立即失效。
#
# 前提：机器上有 node（fleet 的 Windows 节点本来就需要 node 跑 ACP）。
param(
  [Parameter(Mandatory = $true)][string]$Url,
  [string]$JoinToken = "",
  [string]$NodeId = "",
  [int]$IntervalMinutes = 1,
  [string]$RepoRoot = "",
  [string]$TaskName = "facet-ops-agent"
)

$ErrorActionPreference = "Stop"
if (-not $RepoRoot) { $RepoRoot = (Get-Location).Path }
$AgentPath = Join-Path $RepoRoot "scripts\ops-agent.mjs"
if (-not (Test-Path $AgentPath)) { throw "找不到 $AgentPath —— 请在 paas 仓根目录跑这个脚本" }

$NodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $NodeExe) { throw "这台机器上没有 node：先装 node 再装代理" }

$NodeIdArgs = @()
if ($NodeId) { $NodeIdArgs = @("--node-id", $NodeId) }

if ($JoinToken) {
  # 一次性 join token 在这里用掉：之后本机只有 24h 短期凭据 + 本机私钥（权限 600）
  & $NodeExe $AgentPath enroll --url $Url --token $JoinToken @NodeIdArgs
  if ($LASTEXITCODE -ne 0) { throw "enroll 失败（token 是否已过期/已被用掉？）" }
  $status = (& $NodeExe $AgentPath status @NodeIdArgs) -join " "
  Write-Host "已登记：$status"
}

$TaskArgs = @("`"$AgentPath`"", "once", "--url", $Url) + $NodeIdArgs
$Action = New-ScheduledTaskAction -Execute $NodeExe -Argument ($TaskArgs -join " ")
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes)
# 用当前用户而不是 SYSTEM：采集面只覆盖这台机器该被看到的部分，权限也给到最小
$Principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null
Write-Host "计划任务 $TaskName 已注册：每 $IntervalMinutes 分钟上报一次（只出站）"
Write-Host "自检：& '$NodeExe' '$AgentPath' once --url $Url"
