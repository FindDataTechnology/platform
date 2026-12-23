# facet-steward-team Specification

## Purpose
主理人团队（facet-steward-team）的契约：三层交互统一入口与拍板纪律、岗位能力声明、能力解析值守职责，以及可独立完成一轮只读值守的工作流（采集 → 按能力选岗 → pack+role ACP 回合 → 契约校验与报告落盘）。

## Requirements

### Requirement: 主理人团队以岗位能力承接值守职责

主理人团队 SHALL 通过岗位能力声明承接定时值守：manifest 与官方种子 SHALL 在 `agents[].serving.card.skills` 声明 `watch.observe` / `watch.report` / `watch.diagnose` / `watch.escalate` / `watch.record` 能力；duty 只声明 `requires` 能力与 `prefer` 顺序，由解析器按能力选岗。五岗数量与全被动约束 MUST 保持不变，MUST NOT 新增「值守官」岗位或给岗位挂 cadence；首版 MUST NOT 授予 `watch.act`。

#### Scenario: 首版能力矩阵按岗位声明
- **WHEN** 读取 `packs/facet-steward-team/manifest.json` 与 `docs/fleet-templates/facet-steward-team.seed.json`
- **THEN** planner 持有 `watch.observe` + `watch.report`，strategist 持有 `watch.observe` + `watch.report` + `watch.diagnose`，steward 持有 `watch.escalate`，scribe 持有 `watch.record`，scout 无值守能力；manifest 与 seed 能力一致且无人持有 `watch.act`

#### Scenario: 主值缺位时按能力降级
- **WHEN** 解析 `tide-watch` 且 planner 不可用
- **THEN** 解析结果落到同时持有 observe+report 的 strategist，而不是默认岗位

#### Scenario: 无合规岗位时如实失败
- **WHEN** 解析 `tide-watch` 且 planner 与 strategist 都不可用，或解析 `tide-diagnose` 且 strategist 不可用
- **THEN** 返回 `ok:false` 与 `error.code="NO_ELIGIBLE_ROLE"`，不产生执行者

#### Scenario: 值守 pack 携带共享 runbook 技能
- **WHEN** 校验主理人团队 pack
- **THEN** 包含 `steward-duty` 技能，声明只读边界、unknown 不算健康、证据来自真实命令与写操作升级主理人；pack 校验零错误

### Requirement: 主理人团队值守工作流可独立跑完一轮定时值守

主理人团队 SHALL 通过 `lib/steward-duty-workflow.js` + `scripts/steward-duty-run.mjs` 独立完成一轮只读值守：采集真实遥测（或 `--fixture` 输入）、`planDutyRun` 按能力选岗、`facet chat --harness <h> --pack packs/facet-steward-team/manifest.json --agent <resolved role>` 真实 ACP 回合、按结构化 JSON 契约校验并把报告落盘 `~/.facet/data/steward-duty/reports/`（schema `steward-duty-report/1`）。

#### Scenario: 一轮 tide-watch 由能力解析出的岗位产出契约 JSON
- **WHEN** 执行 `node scripts/steward-duty-run.mjs --duty tide-watch --harness doubao --json`（真实遥测或 fixture）
- **THEN** 解析到持有 `watch.observe`+`watch.report` 的 planner（缺位降 strategist），ACP 回合返回的 JSON 通过 `validateDutyOutput`（status/summary/evidence/changes/escalate/needsUserDecision 齐备），报告文件落盘且 `planned.assignee.id` 与解析一致

#### Scenario: 探针失败或心跳过期不伪造健康
- **WHEN** 泵心跳文件缺失/过期（>10 分钟）或任一探针命令失败
- **THEN** 采集结果对应槽位为 `ok:false` 或 `flags` 含 `pump_heartbeat_stale_or_unreadable` / `disk_below_red_line`，不会出现健康读数

#### Scenario: 契约破坏或运行失败不算判词
- **WHEN** ACP 回合报错，或答案非 JSON，或 `evidence` 为空、`status` 不在 `healthy|issue|unknown`、`escalate` 非 `null|object`、`needsUserDecision` 非布尔
- **THEN** 运行器退出码 1、`validated=false`、不写 healthy 报告

#### Scenario: unknown 不当 pass、无合规岗位如实失败
- **WHEN** 合契约的判词 `status=unknown`，或 duty 未知 / planner+strategist 均不可用
- **THEN** `unknown` 退出 4 且 `ok:false`；未知 duty 或 `NO_ELIGIBLE_ROLE` 退出 2 且不产生执行者
