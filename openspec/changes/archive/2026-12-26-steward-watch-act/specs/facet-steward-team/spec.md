# facet-steward-team Specification

## Purpose

当前主理人团队值守（steward-duty-run.mjs / facet work duty executor）只读：发现问题写 issue + escalate，所有卡点仍要用户或外部会话手工处理。用户要求把卡点全部交给主理人团队处理、真正承接定时任务职责。 但直接开放写权限风险高：容易绕过 Tide gate、手改 SQL/共享主树、降并发或误杀进程。需要把 watch.act 定义成**受委托状与显式白名单策略门控的最小修复能力**：默认只读升级；只有 owner 写好策略文件并处于 act 模式时，才执行固定目录里的 Tide 公开 CLI 最小修复动作，每次动作留审计、可回读、失败如实上报。

## MODIFIED Requirements

### Requirement: 主理人团队以岗位能力承接值守职责

主理人团队 SHALL 通过岗位能力声明承接定时值守：manifest 与官方种子 SHALL 在 `agents[].serving.card.skills` 声明 `watch.observe` / `watch.report` / `watch.diagnose` / `watch.escalate` / `watch.record` 与受策略门控的 `watch.act` 能力；duty 只声明 `requires` 能力与 `prefer` 顺序，由解析器按能力选岗。五岗数量与全被动约束 MUST 保持不变，MUST NOT 新增「值守官」岗位或给岗位挂 cadence；`watch.act` 首版 MUST 仅授予 steward 岗位，且 MUST 受 `steward-watch-act` 的策略文件、白名单与 `--act` 显式开关三重门控，其他岗位 MUST NOT 持有 `watch.act`。

#### Scenario: 首版能力矩阵按岗位声明
- **WHEN** 读取 `packs/facet-steward-team/manifest.json` 与 `docs/fleet-templates/facet-steward-team.seed.json`
- **THEN** planner 持有 `watch.observe` + `watch.report`，strategist 持有 `watch.observe` + `watch.report` + `watch.diagnose`，steward 持有 `watch.escalate` + `watch.act`，scribe 持有 `watch.record`，scout 无值守能力；manifest 与 seed 能力一致，仅 steward 持有 `watch.act`

#### Scenario: 主值缺位时按能力降级
- **WHEN** 解析 `tide-watch` 且 planner 不可用
- **THEN** 解析结果落到同时持有 observe+report 的 strategist，而不是默认岗位

#### Scenario: 无合规岗位时如实失败
- **WHEN** 解析 `tide-watch` 且 planner 与 strategist 都不可用，或解析 `tide-diagnose` 且 strategist 不可用
- **THEN** 返回 `ok:false` 与 `error.code="NO_ELIGIBLE_ROLE"`，不产生执行者

#### Scenario: 值守 pack 携带共享 runbook 技能
- **WHEN** 校验主理人团队 pack
- **THEN** 包含 `steward-duty` 技能，声明只读边界、unknown 不算健康、证据来自真实命令与写操作升级主理人；pack 校验零错误

## ADDED Requirements

### Requirement: `watch.act` 受策略门控的最小修复执行器

主理人团队 SHALL 通过 `lib/steward-watch-act.js` 提供受控的 `watch.act` 最小修复能力：读取 `~/.facet/data/steward-duty/act-policy.json`（`STEWARD_ACT_POLICY_PATH` 覆盖）的 `mode`、`allowedActions`、`deniedActions`、`maxActionsPerRound`；策略缺失/非法 MUST 按 `advise` 拒绝一切执行。动作 MUST 限定为闭合目录中的固定 `tide` 子命令（`tide-requeue`、`tide-pool-resume`、`tide-pool-promote`），MUST 用 `execFile` 固定 argv、禁止 shell 并校验 target。判定 MUST 同时要求 actor 持有 `watch.act`（仅 steward）、策略为 `act`、动作在白名单且未超上限、调用方显式传 `--act`；每次判定与执行 MUST 落审计到报告的 `watchAct` 字段，失败如实记录不吞。

#### Scenario: 默认只读升级，零写操作
- **WHEN** 策略文件缺失/非法/`mode:"advise"`，或运行器未传 `--act`
- **THEN** 即使报告含 `escalate.suggestedAction`，执行器也不调用任何外部命令（exec 调用 0 次），报告只记录 escalate/advise 决策，round 退出码与判词不受影响

#### Scenario: 白名单动作在 `act` 模式下按固定 argv 执行
- **WHEN** 策略 `mode:"act"`、`allowedActions` 含 `tide-requeue`、actor 为 steward（含 `watch.act`）、运行器传 `--act`，报告 `status="issue"` 且 `escalate.suggestedAction={type:"tide-requeue",target:"<合法 taskId>",reason:"..."}`
- **THEN** 执行器只调用 `tide requeue <taskId> --reason <reason> --json`（无 shell 展开），审计记录 `{type,target,argv,decision:"execute",ok,exitCode,at}` 写入 `report.watchAct.executed`；exit 非 0 时 `ok:false` 并保留 stderr 摘要且不改写原判词

#### Scenario: 越权/注入/超限一律拒绝
- **WHEN** 动作类型不在白名单（如 `psql`、`git-merge`、`tide-pool-pause`、`tide-cancel`）、target 含 shell 元字符或路径穿越、actor 不持有 `watch.act`（planner/strategist）、或同轮已超 `maxActionsPerRound`
- **THEN** `decideWatchAction` 返回 `deny` 与明确 reason，exec 调用 0 次，决策记入 `report.watchAct.decisions`

#### Scenario: dry-run 只记录不执行
- **WHEN** 策略 `mode:"dry-run"` 且 `--act` 已传
- **THEN** 记录将执行的 argv 在 `report.watchAct.decisions` 中，exec 调用 0 次

#### Scenario: suggestedAction 形状非法算契约失败
- **WHEN** duty 输出含 `escalate.suggestedAction` 但缺少非空 `type`/`target`/`reason` 或类型非字符串
- **THEN** `validateDutyOutput` 判定契约失败（运行器退出 1），不进入动作判定、不执行任何命令