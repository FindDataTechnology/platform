---
lane: fix
stories:
  - us-tb-self-iteration-usage
---

# Change: team-self-iteration-usage-evidence

## Why

`product-blueprints/team-builder.yaml` 的故事 `us-tb-self-iteration-usage`（团队按实际使用情况定期自迭代：只出建议单，人批后生效）的实现已在上一批落地（sprint-20261229-000715 pkt-099）：

- `lib/team-usage-iteration.js`：纯函数层——`aggregateUsageLedger` 聚合台账（回合成败 / 工具调用 / 采纳与驳回 / RBAC 拒绝 / 成本 + 证据引用），`buildUsageEvidence` 产出含轮次 / 指标 / 证据引用的证据块，`planUsageIteration` 规划 persona / memory / permission 建议单（数据不足或台账缺失返回「证据不足，不提案」），`verifyUsageIteration` 输出「改善 / 未见改善 / 证据不足」三态复验（证据不足永不宣称改善），`configDiffForMembers` 证明未批准前配置 diff 为空。
- `server/team-usage-iteration.js`：运行层——`readUsageLedger` 读真实台账表（`member_turn_events` / `fleet_interaction_traces` / `decision_items` / `fleet_rbac_decisions`，缺表标 `ledgerMissing`），`runUsageIterationCycle` 先复验上期已落地建议再跑本期周期（建议单写入拍板队列，配置 diff 恒为空；数据不足或台账缺失如实记录「证据不足，不提案」），`applyUsageIterationProposal` 只在拍板批准回调里落地 memory / rbac 改动，`rejectUsageIterationProposal` 终态标记，`attachUsageIterationSweep` 每活跃团队每 ISO 周一次周期扫描。
- `server/routes/fleets.js` + `server/routes/fleets-db.js` + `server.js`：`GET /:id/usage-iterations` / `POST /:id/usage-iterations/run` 读写面、拍板批准 / 驳回回调接入 `applyUsageIterationProposal` / `rejectUsageIterationProposal`、`fleet_usage_iterations` 表与平台启动时挂载周期扫描。
- `test/team-usage-iteration.test.mjs`（10 条）与 `test/team-usage-iteration-routes.test.mjs`（3 条）覆盖 A1/A2/A3 的核心路径。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml` 场景声明，Tide 的实时缺口扫描持续把该故事判成 story gap，场景证据链无法闭合。本 change 只做验收收口：新增独立可复跑的 story 场景探针、建立 story-evidence change 并登记 `links.changes`，不改已经生效的自迭代运行时行为，不改故事正文与 `status: ready`（不手改 verified），也不改历史归档。

## Stories

- `us-tb-self-iteration-usage` — 团队按实际使用情况定期自迭代（只出建议单，人批后生效）（r-owner / r-builder，yizuo-platform）。

## What Changes

1. 新增 `scripts/test-team-usage-iteration-stories.mjs`：三条场景的真实可执行判据（独立探针，带 lane-skip 标记；真实 SQLite 团队库 + 真实使用台账表 + 真实回环 HTTP 路由）：
   - `A1`：种入 4 轮（1 成功 / 3 失败，均有计价）、2 条带工具调用的交互轨迹、2 条已裁决拍板（1 采纳 / 1 驳回）；用真实 `attachUsageIterationSweep` 在周期到点触发本周期 → 产出建议单，证据含 `rounds=4`、指标（ok=1 / failed=3 / failRate=0.75 / toolCalls=3 / adopted=1 / rejected=1 / costUsd=0.4）与证据引用（4 轮 + 2 轨迹 + 2 拍板）；真实 HTTP `GET /api/fleets/:id/decisions` 读到该 `usage-iteration` 拍板项（route=owner、state=open、detail 带证据与待批改动），`GET /api/fleets/:id/usage-iterations` 读到 `proposed` 周期记录；未批准前 `configDiffForMembers` 为空且成员 memory / rbac 逐字段不变。
   - `A2`：三个独立团队分别走 基线 4 轮（failRate 0.75）→ HTTP 周期 run 产出建议单 → 真实 HTTP `POST /decisions/:itemId/approve` 批准并落地（`usageIteration.ok=true`、configDiff 仅 memory 1 项、成员 memory 写入优化指引、周期记录 `applied` 带 `appliedAt`）→ 种入投后窗口数据 → 下一周期 HTTP run 复验：投后 4 轮 1 失败报「改善」（failRate 0.75→0.25、claimImproved=true）；投后 4 轮 3 失败报「未见改善」（claimImproved=false）；投后仅 1 轮报「证据不足」（message=`证据不足，不宣称改善`、claimImproved=false、postValue=null，不得宣称已改善）；存储的周期记录转为 `verified` 且复验结论一致。
   - `A3`：数据不足（窗口内仅 1 轮 < minTurns 4）用真实周期扫描触发 → `insufficient_evidence` / `proposed=false` / message=`证据不足，不提案` / proposal=null / decision=null，HTTP 拍板队列零新增，周期记录如实保留 `insufficient_evidence` 与轮次 1，成员配置零变化；台账缺失（`DROP TABLE member_turn_events`）→ `readUsageLedger` 标 `ledgerMissing` 并点名缺失表，HTTP `POST /usage-iterations/run` 返回 `insufficient_evidence` / `reason=ledger_missing` / 「证据不足，不提案」/ 无拍板项，拍板队列零新增，周期记录如实留痕。
2. 新增 `openspec/changes/team-self-iteration-usage-evidence/acceptance.yaml`：以 `command-succeeds` 声明覆盖 `us-tb-self-iteration-usage.A1` / `.A2` / `.A3`。
3. 新增 `openspec/changes/team-self-iteration-usage-evidence/specs/team-self-iteration-usage-evidence/spec.md` 规格增量（Purpose + 4 条 ADDED Requirement）。
4. `product-blueprints/team-builder.yaml`：为 `us-tb-self-iteration-usage` 登记 `links.changes: [team-self-iteration-usage-evidence]`，蓝图 `version: 6 → 7` 并追加 history v7；故事 `status` 保持 `ready`、正文与三条验收场景不变。

## 判据口径

- `A1`：`node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A1` → `pass us-tb-self-iteration-usage.A1`（exit 0）：带证据建议单进 owner 拍板队列；未批准前配置 diff 为空。
- `A2`：`node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A2` → `pass us-tb-self-iteration-usage.A2`（exit 0）：批准落地后下一周期复验三态齐全（改善 / 未见改善 / 证据不足），证据不足时 `claimImproved=false` 且不宣称改善。
- `A3`：`node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A3` → `pass us-tb-self-iteration-usage.A3`（exit 0）：数据不足与台账缺失均如实报「证据不足，不提案」，不凑建议单。
- `node --test test/team-usage-iteration.test.mjs test/team-usage-iteration-routes.test.mjs test/owner-inbox-consequence.test.mjs` → 22/22 通过。
- `node scripts/check-story-acceptance-decl.mjs team-self-iteration-usage-evidence` → 3 scenario declaration(s) valid。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml` → strict 通过（version 7）。
- `openspec validate team-self-iteration-usage-evidence --strict` → valid。

## Non-goals

- 不改 `lib/team-usage-iteration.js`、`server/team-usage-iteration.js`、`server/routes/fleets.js`、`server/routes/fleets-db.js`、`server/owner-inbox.js`、`server.js` 的既有运行时行为与 schema；
- 不改 `product-blueprints/team-builder.yaml` 的故事正文 / acceptance 文本 / `status: ready`；
- 不改历史归档 change，不把故事手改成 verified（由 Tide gate/证据链判定）；
- 不覆盖生产 PG 集群或真实线上团队数据（探针以真实 SQLite 团队库 + 真实台账表 + 真实回环 HTTP 验证）。

## Impact

- 文档：`product-blueprints/team-builder.yaml`（links.changes + version 7 + history v7）、`openspec/changes/team-self-iteration-usage-evidence/*`。
- 测试探针：`scripts/test-team-usage-iteration-stories.mjs`（独立探针；无参被单元分片收集时按 lane-skip 约定退出 0）。
- 既有测试回归：`test/team-usage-iteration.test.mjs`、`test/team-usage-iteration-routes.test.mjs`、`test/owner-inbox-consequence.test.mjs`。