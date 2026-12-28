# Tasks: team-self-iteration-usage-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-team-usage-iteration-stories.mjs`：`us-tb-self-iteration-usage` 三条场景的真实可复跑探针（真实 SQLite 团队库 + 真实使用台账表 + 真实回环 HTTP 路由）——A1 周期到点产出带证据（轮次/指标/证据引用）建议单进 owner 拍板队列且未批准前配置 diff 为空；A2 经 HTTP 批准落地后下一周期复验报告改善 / 未见改善 / 证据不足三态（证据不足时 claimImproved=false 不宣称改善）；A3 数据不足与台账缺失均如实报「证据不足，不提案」且拍板队列零新增、不凑建议单
- [x] 1.2 新增 `openspec/changes/team-self-iteration-usage-evidence/acceptance.yaml`，以 `command-succeeds` 声明覆盖 `us-tb-self-iteration-usage.A1` / `.A2` / `.A3`
- [x] 1.3 新增 `specs/team-self-iteration-usage-evidence/spec.md` 规格增量（Purpose + 4 条 ADDED Requirement），锁住带证据建议单与批准前配置零变化、三态复验与证据不足不宣称改善、证据不足/台账缺失如实报「证据不足，不提案」、可复跑探针与双侧登记口径
- [x] 1.4 核对既有实现 `lib/team-usage-iteration.js` / `server/team-usage-iteration.js` / `server/routes/fleets.js` / `server/routes/fleets-db.js` 与测试 `test/team-usage-iteration.test.mjs` / `test/team-usage-iteration-routes.test.mjs` 覆盖 A1/A2/A3，无需改运行时行为
- [x] 1.5 在 `product-blueprints/team-builder.yaml` 为 `us-tb-self-iteration-usage` 登记 `links.changes: [team-self-iteration-usage-evidence]`，蓝图 version 6→7 并追加 history v7（故事正文与 `status: ready` 保持不变，不手改 verified）

## 2. 验证

- [x] 2.1 `node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A1` → `pass us-tb-self-iteration-usage.A1: 周期到点产出带证据建议单（轮次 4 / 失败 3 / 失败率 0.75 / 工具调用 3 / 采纳 1 / 驳回 1 / 成本 0.4；证据引用 4 轮+2 轨迹+2 拍板）进 owner 拍板队列；未批准前配置 diff 为空`
- [x] 2.2 `node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A2` → `pass us-tb-self-iteration-usage.A2: 批准落地后下一周期三态复验：改善分支=改善；未见改善分支=未见改善；证据不足分支=证据不足（证据不足时 claimImproved=false 且不宣称改善）`
- [x] 2.3 `node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A3` → `pass us-tb-self-iteration-usage.A3: 数据不足（1 轮）报「证据不足，不提案」且拍板队列零新增；台账缺失（member_turn_events 缺表）同样如实报证据不足、不凑建议单`
- [x] 2.4 `node --test test/team-usage-iteration.test.mjs test/team-usage-iteration-routes.test.mjs test/owner-inbox-consequence.test.mjs` → `tests 22 / pass 22 / fail 0`
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs team-self-iteration-usage-evidence` → `team-self-iteration-usage-evidence: 3 scenario declaration(s) valid`
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml` → strict 通过（version 7）；`openspec validate team-self-iteration-usage-evidence --strict` → valid；`node scripts/openspec-ensure-purpose.mjs --root . --change team-self-iteration-usage-evidence` → 已在 delta spec 带 Purpose
- [x] 2.7 `node --test lib/story-evidence-decl.test.js` → 通过；`git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/team-self-iteration-usage-evidence/spec.md` 合并进 `openspec/specs/team-self-iteration-usage-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: ready` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。