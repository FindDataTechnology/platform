# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-cite-graph` 登记 `links.changes: [serious-text-cite-graph-evidence]`，蓝图 version 10→11 并追加 history v11（故事正文与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-text-stories.mjs --story us-st-cite-graph --scenario acc-st-graph-1|2`，声明覆盖 `us-st-cite-graph.acc-st-graph-1` / `us-st-cite-graph.acc-st-graph-2`
- [x] 1.3 新增 `specs/serious-text-cite-graph-evidence/spec.md` 规格增量（Purpose + 3 条 ADDED Requirement），锁住正向/反向引证与出处三件套、缺失目标「目标不在语料」保留与 `complete=false`、可复跑探针证据口径
- [x] 1.4 核验既有探针 `scripts/test-serious-text-stories.mjs` 的 `us-st-cite-graph.acc-st-graph-1|2` 直接调用真实实现 `lib/legal-text-caliber.js` + `lib/legal-text-cite-graph.js` 并逐条断言被引条文与出处三件套、反向引用方、缺失目标标注与 `complete=false`

## 2. 验证

- [x] 2.1 `node scripts/test-serious-text-stories.mjs --story us-st-cite-graph --scenario acc-st-graph-1` → `pass us-st-cite-graph.acc-st-graph-1: 正向返回被引条文 statute:civil-code:577（出处 bundled-sample.statutes/2026-12-27）；反向列出引用方 case:sample:contract-breach,statute:admin-penalty-law:32`
- [x] 2.2 `node scripts/test-serious-text-stories.mjs --story us-st-cite-graph --scenario acc-st-graph-2` → `pass us-st-cite-graph.acc-st-graph-2: 被引条文 statute:absent:999 标记「目标不在语料」，cites 保留 1 条、complete=false`
- [x] 2.3 `node --test lib/legal-text-cite-graph.test.js server/routes/legal-text.test.js` → `tests 51 / pass 51 / fail 0`（含真实 loopback HTTP + 真盘语料文件引证正反向与缺失目标测试）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs serious-text-cite-graph-evidence` → `serious-text-cite-graph-evidence: 2 scenario declaration(s) valid`
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` → `OK — 17 story(ies), version 11` / `✔ strict 通过`；`openspec validate serious-text-cite-graph-evidence --strict` → `Change 'serious-text-cite-graph-evidence' is valid`；`node scripts/openspec-ensure-purpose.mjs --root . --change serious-text-cite-graph-evidence` → 已在 delta spec 带 Purpose
- [x] 2.6 `node --test lib/story-evidence-decl.test.js` → `tests 8 / pass 8 / fail 0`；`git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/serious-text-cite-graph-evidence/spec.md` 合并进 `openspec/specs/serious-text-cite-graph-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。