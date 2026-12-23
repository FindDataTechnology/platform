# facet-steward-team Specification

## ADDED Requirements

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
