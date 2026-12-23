# facet-steward-team Specification

## Purpose
TBD - created by archiving change steward-team-duty. Update Purpose after archive.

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
