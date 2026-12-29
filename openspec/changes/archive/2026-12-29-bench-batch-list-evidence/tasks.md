# Tasks

## 1. 故事证据载体

- [x] 1.1 复核既有实现：`lib/bench-batch-list.js`（`listBatchGroups` / `normalizeBatchRow` / `filterBatchesByDomain` / `normalizeDomainFilter`，固定字段集 `BATCH_FIELDS`、三域顺序 `legal / gov / ontology`、`data-ontology` → `ontology`、无 `domain` 进 `unassigned` 不猜域、非法筛选 `RangeError`）、`lib/bench-pipeline-client.js` 的 `listPipelineBatches`（经 MCP `pipeline_list` 取数）与 `server/bench-ops-mcp.js` 的 `bench_batch_list` 工具已落地；`test/bench-batch-list.test.mjs`、`test/bench-pipeline-client.test.mjs` 与 2026-12-27 实读 `pipeline_list` 夹具（6 条 sale 批次、无 `domain`）已有覆盖；`scripts/test-bench-stories.mjs` 此前缺该故事场景判据
- [x] 1.2 `scripts/test-bench-stories.mjs` 新增 `us-bench-batch-list.acc-bench-batch-1` 与 `acc-bench-batch-2` 两条可复跑判据：经真实客户端 `listPipelineBatches` 走完整 MCP 握手（脚本化传输，不联网）+ `listBatchGroups`，以 2026-12-27 实读回执与派生三域行断言按时间倒序、8 个验收字段口径、`domain` 不猜域与归一、三域分组/筛选一致与非法筛选 fail-closed
- [x] 1.3 新增 `acceptance.yaml`，以 `command-succeeds` 绑定两条场景到 `node scripts/test-bench-stories.mjs --story us-bench-batch-list --scenario acc-bench-batch-1|2`，expect `pass`（覆盖该故事全部 2 条 Given/When/Then 场景）
- [x] 1.4 新增 `specs/bench-batch-list-evidence/spec.md` 规格增量（两场景口径 + 声明/蓝图双侧登记）
- [x] 1.5 `product-blueprints/bench.yaml` 为 `us-bench-batch-list` 登记 `links.changes: [bench-batch-list-evidence]`，version 10→11、updated 2026-12-29 并追加 history v11（故事正文、验收文本与 `status: draft` 保持不变）

## 2. 验证

- [x] 2.1 `node scripts/test-bench-stories.mjs --story us-bench-batch-list --scenario acc-bench-batch-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-bench-stories.mjs --story us-bench-batch-list --scenario acc-bench-batch-2` → pass（exit 0）
- [x] 2.3 全量 bench 故事场景判据 18 条（batch-list 2、batch-compare 2、batch-provenance 2、batch-quarantine 2、domain-units 2、mcp-batch 2、rubric-config 2、same-address 2、verdict-export 2）→ 18 pass / 0 fail
- [x] 2.4 `node --test test/bench-batch-list.test.mjs test/bench-pipeline-client.test.mjs` → tests 19 / pass 19 / fail 0
- [x] 2.5 `node --test scripts/test-bench-ops-client.mjs` → tests 43 / pass 43 / fail 0
- [x] 2.6 `node scripts/check-story-acceptance-decl.mjs bench-batch-list-evidence` → 2 scenario declaration(s) valid
- [x] 2.7 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → OK — 10 story(ies), version 11
- [x] 2.8 `openspec validate bench-batch-list-evidence --strict` → valid
- [x] 2.9 `node scripts/openspec-ensure-purpose.mjs --root . --change bench-batch-list-evidence` → 已在 delta spec 带 Purpose（exit 0）
- [x] 2.10 缺口扫描：`story:bench:us-bench-batch-list` 不再列为 story gap（linked changes: bench-batch-list-evidence）
- [x] 2.11 `git diff --check` 通过；变更摘要对象实例经 `validateObjectDocument` 校验有效

## Workflow follow-up

- 归档时把 `specs/bench-batch-list-evidence/spec.md` 合并进 `openspec/specs/bench-batch-list-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-bench-batch-list` 的 `status` 保持 `draft`，本 change 不手改蓝图状态；上游 `pipeline_list` 行落 `domain` 后以新的带日期真实回执复核判据。