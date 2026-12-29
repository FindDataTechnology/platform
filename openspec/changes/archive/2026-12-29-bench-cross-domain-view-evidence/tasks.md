# Tasks

## 1. 故事证据载体

- [x] 1.1 复核既有实现：`lib/bench-cross-domain-view.js`（`buildCrossDomainView` / `renderCrossDomainTable`，schema `bench-cross-domain-view/v1`，固定三域行 `legal / gov / ontology`、同一套 `PROGRESS_FIELDS`、每域取最近一批展示 `score / n_passed / n_criteria` 并派生 `pass_rate / score_rate`，缺域 `status="no_batch"` + `status_text="暂无批次"` 指标 `null`，无 domain 行留 `unassigned` 不猜域，隔离账本默认排除并注明）、`lib/bench-pipeline-client.js` 的 `crossDomainViewFromPipeline` 与 `server/bench-ops-mcp.js` 的 `bench_cross_domain_view` 已落地；`test/bench-cross-domain-view.test.mjs`（13 条）已有覆盖；`scripts/test-bench-stories.mjs` 此前缺该故事场景判据
- [x] 1.2 `scripts/test-bench-stories.mjs` 新增 `us-bench-cross-domain-view.acc-bench-cross-1` 与 `acc-bench-cross-2` 两条可复跑判据：经真实客户端 `crossDomainViewFromPipeline` 走完整 MCP 握手（脚本化传输，不联网）+ `buildCrossDomainView` / `renderCrossDomainTable`，以 2026-12-27 实读行形状派生的三域行断言三域最近各一批同屏展示与字段口径一致，并以缺 `gov` 行与实读无 `domain` 回执断言「暂无批次」不报错不阻塞
- [x] 1.3 新增 `acceptance.yaml`，以 `command-succeeds` 绑定两条场景到 `node scripts/test-bench-stories.mjs --story us-bench-cross-domain-view --scenario acc-bench-cross-1|2`，expect `pass`（覆盖该故事全部 2 条 Given/When/Then 场景）
- [x] 1.4 新增 `specs/bench-cross-domain-view-evidence/spec.md` 规格增量（两场景口径 + 声明/蓝图双侧登记）
- [x] 1.5 `product-blueprints/bench.yaml` 为 `us-bench-cross-domain-view` 登记 `links.changes: [bench-cross-domain-view-evidence]`，version 11→12、updated 2026-12-29 并追加 history v12（故事正文、验收文本与 `status: draft` 保持不变）

## 2. 验证

- [x] 2.1 `node scripts/test-bench-stories.mjs --story us-bench-cross-domain-view --scenario acc-bench-cross-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-bench-stories.mjs --story us-bench-cross-domain-view --scenario acc-bench-cross-2` → pass（exit 0）
- [x] 2.3 `node --test test/bench-cross-domain-view.test.mjs` → tests 13 / pass 13 / fail 0
- [x] 2.4 全量 bench 故事场景判据 20 条（新增 cross-domain-view 2，其余 18 条既有）→ 20 pass / 0 fail
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs bench-cross-domain-view-evidence` → 2 scenario declaration(s) valid
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → OK — 10 story(ies), version 12
- [x] 2.7 `openspec validate bench-cross-domain-view-evidence --strict` → valid
- [x] 2.8 `node scripts/openspec-ensure-purpose.mjs --root . --change bench-cross-domain-view-evidence` → 已具备 Purpose（exit 0）
- [x] 2.9 缺口扫描：`story:bench:us-bench-cross-domain-view` 不再列为 story gap（linked changes: bench-cross-domain-view-evidence）
- [x] 2.10 `git diff --check` 通过；变更摘要对象实例经 `validateObjectDocument` 校验有效

## Workflow follow-up

- 归档时把 `specs/bench-cross-domain-view-evidence/spec.md` 合并进 `openspec/specs/bench-cross-domain-view-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-bench-cross-domain-view` 的 `status` 保持 `draft`，本 change 不手改蓝图状态；上游 `pipeline_list` 行落 `domain` 后以新的带日期真实回执复核判据。
