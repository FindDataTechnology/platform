# Tasks

## 1. 故事证据载体

- [x] 1.1 `scripts/test-bench-stories.mjs` 新增 `us-bench-batch-provenance.acc-bench-pv-1` 与 `acc-bench-pv-2` 两条判据：直接 import 并调用 `lib/bench-batch-provenance.js`、`lib/bench-batch-list.js`、`lib/bench-batch-compare.js` 的真实实现，以知验台内核真实落盘的 `criteria_results` 夹具断言批次元信息两口径字段、同指纹差异归属被测对象（`difference_source="subject"`）、指纹不同前置「口径已变」+ `requires_confirmation=true` + 差异数 withheld、显式确认后释放且提示保留、`model_version` 单变也过门
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定两条场景到 `node scripts/test-bench-stories.mjs --story us-bench-batch-provenance --scenario acc-bench-pv-1|2`，expect `pass`
- [x] 1.3 新增 `specs/bench-batch-provenance-evidence/spec.md` 规格增量（两场景口径 + 口径门行为 + 声明/蓝图双侧登记）
- [x] 1.4 `product-blueprints/bench.yaml` 为 `us-bench-batch-provenance` 登记 `links.changes: [bench-batch-provenance-evidence]`，version 4→5、updated 2026-12-29 并追加 history v5（`status: draft` 保持不变）

## 2. 验证

- [x] 2.1 `node scripts/test-bench-stories.mjs --story us-bench-batch-provenance --scenario acc-bench-pv-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-bench-stories.mjs --story us-bench-batch-provenance --scenario acc-bench-pv-2` → pass（exit 0）
- [x] 2.3 既有 4 条 bench 场景判据（acc-bench-mcp-1/2、acc-bench-addr-1/2）保持 pass
- [x] 2.4 `node --test test/bench-batch-provenance.test.mjs test/bench-batch-compare.test.mjs test/bench-batch-list.test.mjs` → tests 24 / pass 24 / fail 0
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs bench-batch-provenance-evidence` → 2 scenario declaration(s) valid
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → OK — 10 story(ies), version 5
- [x] 2.7 `openspec validate bench-batch-provenance-evidence --strict` → valid
- [x] 2.8 biome check、`node --check`、`git diff --check` 通过

## Workflow follow-up

- 归档时把 `specs/bench-batch-provenance-evidence/spec.md` 合并进 `openspec/specs/bench-batch-provenance-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-bench-batch-provenance` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。