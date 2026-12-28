# team-self-iteration-usage-evidence Specification

## Purpose

锁定 team-builder 蓝图 `us-tb-self-iteration-usage`（团队按实际使用情况定期自迭代：只出建议单，人批后生效）三条验收场景的可执行判据：按周期读取团队真实使用台账（回合成败 / 工具调用 / 采纳与驳回 / 成本）产出带证据（轮次 / 指标 / 证据引用）的优化建议单进拍板队列且未批准前配置零变化（A1）；建议经批准落地后下一周期复验并如实报告「改善 / 未见改善 / 证据不足」三态，证据不足不得宣称已改善（A2）；使用数据不足或台账缺失时如实报「证据不足，不提案」，不凑建议单（A3）。探针 `scripts/test-team-usage-iteration-stories.mjs` 直接驱动真实实现（`lib/team-usage-iteration.js` + `server/team-usage-iteration.js` + 真实 SQLite 团队库与使用台账表 + 真实回环 HTTP 路由）取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 迭代周期到点产出带证据的优化建议单进拍板队列，未批准前团队配置零变化

当团队窗口内有可读的真实使用台账（回合成败 / 工具调用 / 拍板采纳与驳回 / 成本）且达到最小轮次门槛时，迭代周期到点 SHALL 产出一份优化建议单（persona / memory / permission / skill 之一）并写入 owner 拍板队列，且证据 MUST 含轮次 `rounds`、指标 `metrics`（ok / failed / failRate / toolCalls / adopted / rejected / costUsd 等）与证据引用 `evidenceRefs`（turns / traces / decisions / rbacDecisions 的真实 id）；建议单 MUST 只描述待批改动，未批准前成员配置 MUST 逐字段零变化（`configDiffForMembers` 为空）。

#### Scenario: 周期到点产出带证据建议单进拍板队列且批准前配置 diff 为空

- **WHEN** 运行 `node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A1`
- **THEN** 退出 0：真实 `attachUsageIterationSweep` 在周期到点触发本周期产出建议单，证据 `rounds=4`、`metrics.failed=3`、`metrics.failRate=0.75`、`metrics.toolCalls=3`、`metrics.adopted=1`、`metrics.rejected=1`、`metrics.costUsd≈0.4`、`evidenceRefs.turns` 4 条 / `traces` 2 条 / `decisions` 2 条；真实 HTTP `GET /api/fleets/:id/decisions` 读到 `itemType=usage-iteration`、`route=owner`、`state=open` 且 `detail.evidence` 带上述轮次 / 指标 / 证据引用；`GET /api/fleets/:id/usage-iterations` 读到 `proposed` 周期记录；未批准前 `configDiffForMembers` 为空且成员 memory / rbac 不变

### Requirement: 建议批准落地后下一周期复验报告三态之一，证据不足时不得宣称已改善

建议单经 owner 拍板批准后 SHALL 由拍板回调落地成员配置改动（`configDiff` 非空且成员配置实际更新），后续周期 MUST 对已落地建议按投后窗口复验并报告「改善 / 未见改善 / 证据不足」三态之一；当投后证据不足（轮次低于 `minPostApplyTurns`、指标不可用或台账缺失）时 MUST 报「证据不足」、`claimImproved=false` 且给出不宣称改善的说明，MUST NOT 宣称已改善。

#### Scenario: 批准落地后下一周期复验覆盖改善 / 未见改善 / 证据不足三态

- **WHEN** 运行 `node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A2`
- **THEN** 退出 0：三个团队分别经真实 HTTP `POST /api/fleets/:id/decisions/:itemId/approve` 批准落地（`usageIteration.ok=true`、`configDiff` 仅 memory 1 项、成员 memory 写入优化指引、周期记录 `applied` 带 `appliedAt`）；下一周期 HTTP run 复验 — 投后 4 轮 1 失败报 `verdict=improved` / `label=改善` / `claimImproved=true`（failRate 0.75→0.25）；投后 4 轮 3 失败报 `verdict=no_improvement` / `label=未见改善` / `claimImproved=false`；投后仅 1 轮报 `verdict=insufficient_evidence` / `label=证据不足` / `claimImproved=false` / `message=证据不足，不宣称改善` / `postValue=null`；存储的周期记录转为 `verified` 且 `verification.verdict` 与响应一致

### Requirement: 使用数据不足或台账缺失时如实报「证据不足，不提案」，不凑建议单

当周期窗口内使用数据不足（轮次低于 `minTurns`）或使用台账缺失（表不存在或数据库句柄不可用）时，迭代周期到点 SHALL 如实报「证据不足，不提案」，记录 `insufficient_evidence` 周期条目且 MUST NOT 产出建议单、MUST NOT 在拍板队列新增条目、MUST NOT 改动成员配置；台账缺失时 MUST 标 `ledgerMissing` 并点名缺失台账表。

#### Scenario: 数据不足或台账缺失均报证据不足且拍板队列零新增

- **WHEN** 运行 `node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A3`
- **THEN** 退出 0：窗口内仅 1 轮时真实周期扫描返回 `status=insufficient_evidence` / `proposed=false` / `message=证据不足，不提案` / `proposal=null` / `decision=null` 且 `configDiff=[]`，HTTP 拍板队列 0 条，周期记录为 `insufficient_evidence` 且如实保留 `evidence.rounds=1` 与摘要「证据不足，不提案」，成员配置零变化；`member_turn_events` 缺表时 `readUsageLedger` 标 `ledgerMissing=true` 并点名 `member_turn_events`，HTTP `POST /api/fleets/:id/usage-iterations/run` 返回 `status=insufficient_evidence` / `reason=ledger_missing` / `message=证据不足，不提案` / `decision=null`，拍板队列 0 条且周期记录如实留痕

### Requirement: 故事场景判据以真实实现的可复跑探针为证据并双侧登记

`scripts/test-team-usage-iteration-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/team-usage-iteration.js`、`server/team-usage-iteration.js`、真实 SQLite 团队库与使用台账表、真实回环 HTTP 路由）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `us-tb-self-iteration-usage` 的 `A1` / `A2` / `A3`，且与蓝图 `links.changes` 双侧登记；故事 `status` 保持 `ready`，不手改 verified。

#### Scenario: 三条场景判据可复跑且声明与双侧登记校验通过

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs team-self-iteration-usage-evidence` 与三条探针命令
- **THEN** 声明校验输出 `team-self-iteration-usage-evidence: 3 scenario declaration(s) valid`，三条探针分别输出 `pass us-tb-self-iteration-usage.A1` / `.A2` / `.A3` 并退出 0；`product-blueprints/team-builder.yaml` 的 `us-tb-self-iteration-usage` 的 `links.changes` 含 `team-self-iteration-usage-evidence` 且 status 仍为 ready