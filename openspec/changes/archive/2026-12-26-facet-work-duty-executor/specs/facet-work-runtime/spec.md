# facet-work-runtime Specification

## Purpose

facet work 已上架（facet-work-runtime），steward-duty-workflow 已能只读跑完一轮值守；但触发与执行仍靠外部 cron 调 scripts/steward-duty-run.mjs（内部 spawnSync facet chat --pack ... --agent ...）。facet work 内置的 createSessionHarnessExecutor 只认 input.prompt，不认 duty/pack+role，值守职责没有真正固化进 FACET 任务执行面。 用户要求主理人团队能以 pack/工作流独立承接当前定时任务职责，不再由外部定时会话的 prompt 驱动。

## ADDED Requirements

### Requirement: `facet work` 内建主理人团队 pack+role 值守执行器

`facet work` SHALL 注册 `kind="harness"`、`capabilities=["steward-duty"]` 的内建值守执行器：读取 `card.input.duty`，经与 `scripts/steward-duty-run.mjs` 共享的 `runStewardDutyRound` 完成采集、`planDutyRun` 选岗、duty prompt、带 pack+role persona/mcpServers 的真实 ACP 会话、JSON 契约校验与报告落盘。成功 MUST 只由「会话正常结束 + 契约通过」判定：`healthy|issue` 成功（issue 原样入证据），`unknown`/契约破坏/会话错误/无合规岗位/落盘失败 MUST 失败。

#### Scenario: 值守卡经 `facet work` 用 pack+role ACP 会话跑完一轮
- **WHEN** 声明并 `run-now` 一张 `input.duty="tide-watch"`、`requires={kinds:["harness"],capabilities:["steward-duty"]}` 的卡（fixture 或真实遥测）
- **THEN** 执行器解析到持有 `watch.observe`+`watch.report` 的 planner（缺位降 strategist），打开 ACP 会话时 `session/new` 收到 `packs/facet-steward-team/manifest.json` 中该岗位的 persona 与 `mcpServers` 行，返回的 JSON 通过 `validateDutyOutput`，报告落盘且任务证据含 `validated:true`、`assignee.id`、`verdict.status`、`reportPath`

#### Scenario: issue 是执行成功但不是 healthy
- **WHEN** ACP 回合返回契约合规且 `status="issue"` 的判词
- **THEN** 任务以 success 结算，证据中 `verdict.status="issue"`、`verdict.escalate`/`needsUserDecision` 原样保留，`verdict.status` 不得被改写成 healthy

#### Scenario: 契约破坏或 unknown 判任务失败
- **WHEN** ACP 回合报错、答案非 JSON、`evidence` 为空、`status` 不在枚举、`status="unknown"`，或报告落盘失败
- **THEN** 任务失败（`success:false`）并带明确 error，证据保留 `validated:false` 或对应 reason，绝不记 success

#### Scenario: 非法 duty 或无合规岗位在开会话前失败
- **WHEN** `input.duty` 缺失/未知，或 `planDutyRun` 返回 `NO_ELIGIBLE_ROLE`
- **THEN** 执行器直接失败且不打开任何 ACP 会话，不回落默认岗位

#### Scenario: runner 与 work 执行器同源
- **WHEN** 用同一份 fixture 分别跑 `scripts/steward-duty-run.mjs --fixture ...` 与 `facet work run-now` 的值守卡
- **THEN** 两者产出的报告在 `schema`、`planned.assignee.id`、`status`、`summary`、`evidence` 契约上一致，证明只有一份 round 实现

#### Scenario: 普通 harness 卡不受影响
- **WHEN** 声明一张不带 `steward-duty` 能力要求的普通 `input.prompt` harness 卡
- **THEN** 仍由原 `createSessionHarnessExecutor` 处理，`session/new` 不携带 pack 上下文，行为与既有测试一致