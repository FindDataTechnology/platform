# facet-steward-team Specification

## Purpose
主理人团队（facet-steward-team）的契约：三层交互统一入口与拍板纪律、岗位能力声明、能力解析值守职责，以及可独立完成一轮只读值守的工作流（采集 → 按能力选岗 → pack+role ACP 回合 → 契约校验与报告落盘）。

## Requirements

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

### Requirement: 主理人团队值守岗位接通永忆与知库

主理人团队 SHALL 把五岗值守接通平台永忆（fd-memory）与知库（fd-knowledge）：pack manifest 与官方种子 MUST 声明合法 `memory` 五轴块与顶层 `mcpServers`（`fd-memory`、`fd-knowledge`），五岗 `agents[].resources.mcpServers` MUST 只引用已声明的 `registryName`；值守运行器 MUST 按 `d/facet-steward-team/<agent>` 解析岗位令牌并在 ACP 会话 env 注入令牌，使 `facet/cli/acp-obligations.mjs` 挂载 fd-memory 与 library；轮前 recall 到的记忆/知识 MUST 有界注入 duty prompt，轮后只对契约通过且 `healthy|issue` 的报告写永忆页并记录 `memory` 元数据。缺令牌或服务不可达 MUST 降级为 `skipped` 并如实写入报告，MUST NOT 伪造已挂载或已写入，MUST NOT 阻断只读值守。

#### Scenario: pack 与种子声明合法且一致
- **WHEN** 校验 `packs/facet-steward-team/manifest.json` 与 `docs/fleet-templates/facet-steward-team.seed.json`
- **THEN** 两份都含 `memory`（`store.home="fleet"`、`read.scope="own+shared"`、`read.budget=1200`、`write.authority="private"`、`process` 合法）与顶层 `mcpServers` 的 `fd-memory`/`fd-knowledge` 声明；五岗 `resources.mcpServers` 只引用这两个 `registryName` 且全被动无 cadence 保持不变；`node scripts/test-facet-steward-team.mjs` 通过

#### Scenario: 有岗位令牌时 ACP 会话挂上永忆与知库
- **WHEN** 以存在的 `planner` 岗位令牌运行一轮 `steward-duty-run --duty tide-watch --harness doubao`
- **THEN** 传给 ACP 会话的 env 含该 harness 对应的 `YONGYI_TOKEN_DOUBAO`/`FACET_MEMORY_TOKEN`，`acp-obligations` 判定 `wired` 含 `fd-memory` 与 `library`；报告 `memory.wired=true` 且 `memory.role="planner"`

#### Scenario: 无令牌或服务不可达时如实降级
- **WHEN** role-tokens 文件缺失/角色无令牌，或 fd-memory/知库请求失败
- **THEN** 报告 `memory.wired=false` 或 `memory.skipped` 含明确原因（如 `no-role-token` / `memory-unreachable`），prompt 不出现伪造的记忆内容，round 仍按契约判词退出 0/3/4 且不受影响

#### Scenario: 轮前 recall 有界注入、轮后只记录有效判词
- **WHEN** 轮前 recall 返回若干值守记忆与知识条目，且本轮判词契约通过为 `issue`
- **THEN** prompt 含不超过 `read.budget` 字符的“已有记忆与知识”段；报告落盘后向永忆写入一条含 reportPath/status/summary 的页，报告 `memory.written=true`；若判词是 `unknown` 或契约未通过则不调用写入

#### Scenario: `--no-memory` 显式关闭
- **WHEN** 运行 `steward-duty-run --duty tide-watch --no-memory`
- **THEN** 不 recall、不注入令牌、不写永忆，报告 `memory.wired=false` 且 `reason="disabled-by-flag"`，其余行为与既有测试一致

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
