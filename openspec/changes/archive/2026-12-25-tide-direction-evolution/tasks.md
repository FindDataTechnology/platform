# Tasks: tide-direction-evolution

## 1. P0 — 方向内核与存储

- [x] 1.1 `lib/blueprint-rules.js` story lifecycle / superseded_by / `storyContractHash` + 校验与单测
- [x] 1.2 `lib/direction-evolution.js` 纯内核（alignment / plan / gate）+ `direction-evolution.test.mjs`
- [x] 1.3 `lib/tide-change-store.js` 5 个新列 + `setChangeDirection` + PG 迁移 SQL + DB-first 测试
- [x] 1.4 `scripts/lib/pull-plan.mjs` / `scripts/tide-drive.mjs` / `scripts/tide-run-backlog.mjs` 派发与 claim/merge 闸门
- [x] 1.5 `scripts/tide-align.mjs`、`scripts/tide-direction.mjs` 与 `scripts/tide.mjs` 注册

## 2. P1 — 流程模板

- [x] 2.1 `lib/tide-flow-templates.js` 新增 `tide-direction` 治理模板、gates、capability 角色
- [x] 2.2 `scripts/tide-flow.mjs` 列表顺序/治理标记、`scripts/test-tide-flow-templates.mjs`、`docs/development-flows.md` 同步

## 3. P2 — runtime 观测

- [x] 3.1 `facet/tide-runtime.js` `direction` section + `summary.direction` + `direction_stale:<n>` issue + 单测

## 4. 蓝图 / change 登记与验证

- [x] 4.1 `product-blueprints/tide.yaml` v55：新增 `us-tide-direction-evolution`、`us-tide-flow-templates`，旧 `us-tide-flow-weight-tiers` 标 superseded
- [x] 4.2 新建 `openspec/changes/tide-direction-evolution/`（proposal/tasks）
- [x] 4.3 跑完 proposal「验证」全部命令并同步部署树/泵树；生成存量处置清单交用户拍板（不自动 apply）