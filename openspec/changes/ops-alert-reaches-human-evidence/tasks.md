# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/ops.yaml` 为 `us-alert-reaches-human` 登记 `links.changes: [ops-alert-reaches-human-evidence]`，蓝图 version 18→19、updated 置 2026-12-29 并追加 history v19（不改故事正文、验收与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/ops-alert-reaches-human-evidence/spec.md`，以 `command-succeeds` 把 `us-alert-reaches-human.A1` / `.A2` 绑定到 `scripts/test-ops-stories.mjs` 的两条既有可跑探针
- [x] 1.3 新增 `.openspec.yaml`（`schema: spec-driven`、`created: 2026-12-29`）与 `proposal.md`（`lane: fix`、`stories: [us-alert-reaches-human]` + `## Stories` 段）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-ops-stories.mjs --story us-alert-reaches-human --scenario A1`（exit 0，`pass us-alert-reaches-human.A1`）
- [x] 2.2 复跑 `node scripts/test-ops-stories.mjs --story us-alert-reaches-human --scenario A2`（exit 0，`pass us-alert-reaches-human.A2`）
- [x] 2.3 复跑相关单测：`node --test lib/alert-reaches-human.test.mjs lib/native-delivery-retirement.test.js lib/notify-ledger-bridge.test.mjs lib/monitoring-adapter.test.js lib/notification-router.test.js lib/notification-channels/index.test.js`（33 tests / 33 pass / 0 fail）
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs ops-alert-reaches-human-evidence`（2 scenario declaration(s) valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ops.yaml`（OK — 14 story(ies), version 19）与 `openspec validate ops-alert-reaches-human-evidence --strict`（valid）

## 3. 诚实边界

- [x] 3.1 全仓 `node scripts/check-product-blueprint.mjs changes --strict` 仍红（11 处基线遗留：facet-bench-observation-readface 场景声明缺失与 zhiyantai-internal 跨仓未检出等），逐条 grep 无 `ops-alert-reaches-human-evidence` / `us-alert-reaches-human`，本包未引入新违例
- [x] 3.2 本包不改已落地实现（`lib/notify-ledger-bridge.js`、`lib/monitoring-adapter.js`、`lib/notification-channels/index.js`、`lib/notification-router.js` 等均在基线），不改蓝图故事状态（保持 `ready`），不触碰历史归档与 Tide 台账

## Workflow follow-up

- [ ] 4.1 归档时合并 `specs/ops-alert-reaches-human-evidence/spec.md` 到 `openspec/specs/ops-alert-reaches-human-evidence/spec.md`；是否把 `us-alert-reaches-human` 升为 verified 由 Tide 集成门禁按本 change 的场景探针结果结算。