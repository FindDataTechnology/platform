# Tasks

## 1. 故事证据载体

- [x] 1.1 复核既有实现：`lib/bench-batch-compare.js`（`compareBatches` / `normalizeBatch` / `sameRubricVersion`，schema `bench-batch-compare/v1`，跨版本 `comparable=false` + 固定提示「跨版本，分数不可直接比」+ `unit_changes=null`；同版本逐单元 `delta_score`/`delta_ratio`/`direction`；口径门由 `lib/bench-batch-provenance.js` 承接）与 `lib/bench-ops-client.js` / `server/bench-ops-mcp.js` 的 `compareVerdictBatches` / `bench_batch_compare` 接线已落地；`test/bench-batch-compare.test.mjs`、`test/bench-batch-provenance.test.mjs` 与 `scripts/test-bench-ops-client.mjs` 已有覆盖；`scripts/test-bench-stories.mjs` 此前缺该故事场景判据
- [x] 1.2 `scripts/test-bench-stories.mjs` 新增 `us-bench-batch-compare.acc-bench-cmp-1` 与 `acc-bench-cmp-2` 两条可复跑判据：直接调用 `compareBatches`，以知验台内核真实落盘的 `criteria_results` 夹具断言跨版本 rubric/分布对照与「跨版本，分数不可直接比」、同版本逐单元分数差与方向（总分与分布相同仍逐单元可见结构差异）
- [x] 1.3 新增 `acceptance.yaml`，以 `command-succeeds` 绑定两条场景到 `node scripts/test-bench-stories.mjs --story us-bench-batch-compare --scenario acc-bench-cmp-1|2`，expect `pass`（覆盖该故事全部 2 条 Given/When/Then 场景）
- [x] 1.4 新增 `specs/bench-batch-compare-evidence/spec.md` 规格增量（两场景口径 + 声明/蓝图双侧登记）
- [x] 1.5 `product-blueprints/bench.yaml` 为 `us-bench-batch-compare` 登记 `links.changes: [bench-batch-compare-evidence]`，version 9→10、updated 2026-12-29 并追加 history v10（故事正文、验收文本与 `status: draft` 保持不变）

## 2. 验证

- [x] 2.1 `node scripts/test-bench-stories.mjs --story us-bench-batch-compare --scenario acc-bench-cmp-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-bench-stories.mjs --story us-bench-batch-compare --scenario acc-bench-cmp-2` → pass（exit 0）
- [x] 2.3 `node --test test/bench-batch-compare.test.mjs test/bench-batch-provenance.test.mjs` → tests 16 / pass 16 / fail 0
- [x] 2.4 `node --test scripts/test-bench-ops-client.mjs` → tests 43 / pass 43 / fail 0
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs bench-batch-compare-evidence` → 2 scenario declaration(s) valid
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → OK — 10 story(ies), version 10
- [x] 2.7 `openspec validate bench-batch-compare-evidence --strict` → valid
- [x] 2.8 `node scripts/openspec-ensure-purpose.mjs --root . --change bench-batch-compare-evidence` → 已具备 Purpose（exit 0）
- [x] 2.9 `git diff --check` 通过；变更摘要对象实例经 `validateObjectDocument` 校验有效

## Workflow follow-up

- 归档时把 `specs/bench-batch-compare-evidence/spec.md` 合并进 `openspec/specs/bench-batch-compare-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-bench-batch-compare` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。