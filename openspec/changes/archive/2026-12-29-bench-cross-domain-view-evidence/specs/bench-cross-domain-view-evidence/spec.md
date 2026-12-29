# bench-cross-domain-view-evidence Specification

## Purpose

锁定 bench 蓝图 `us-bench-cross-domain-view` 的故事证据口径：以本仓 `lib/bench-cross-domain-view.js` 的 `buildCrossDomainView` / `renderCrossDomainTable` 与 `lib/bench-pipeline-client.js` 的 `crossDomainViewFromPipeline` 真实执行结果为证据源，判定「取三域最近各一批，按 domain 分组展示 score、n_passed、n_criteria，三域最新进度同屏可比、字段口径一致」与「某域暂无批次时渲染对比视图显示『暂无批次』而非报错或空白，不阻塞其余两域展示」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 三域最新进度同屏可比且字段口径一致

当 `pipeline_list` 批次行含 `domain` 标识时，`crossDomainViewFromPipeline` SHALL 经真实 MCP 握手取数并交给 `buildCrossDomainView`，返回固定顺序 `legal / gov / ontology` 的三域行；每域 MUST 按 `created_at` 倒序取最近一批，展示 `score`、`n_passed`、`n_criteria` 并派生 `pass_rate`、`score_rate`，`data-ontology` 活键 MUST 归一为 `ontology`；三域行 MUST 使用同一套 `PROGRESS_FIELDS` 字段集合（字段口径一致），且 `renderCrossDomainTable` 同屏输出三域可比表格。

#### Scenario: 取三域最近各一批按 domain 分组展示关键指标（acc-bench-cross-1）

- **GIVEN** 批次行均含 `domain` 标识：`legal` #11（2026-12-20，1/2）与 #14（2026-12-22，0/2）、`gov` #12（2026-12-21，4/5）、`ontology` 活键行 #13（`data-ontology`，2026-12-19，3/3）与 #15（2026-12-18，2/2）
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-cross-domain-view --scenario acc-bench-cross-1`
- **THEN** 退出 0 并输出 `pass us-bench-cross-domain-view.acc-bench-cross-1`：实际调用 `pipeline_list(limit=20)`；视图 schema 为 `bench-cross-domain-view/v1`、`fields` 等于 `PROGRESS_FIELDS`；三域行顺序 `legal / gov / ontology`（标签 法律/政务/数据本体），最近一批分别为 `legal #14`（score 0 / max_score 2 / n_passed 0 / n_criteria 2 / pass_rate 0 / score_rate 0）、`gov #12`（4/5 / 4 / 5 / 0.8 / 0.8）、`ontology #13`（3/3 / 3 / 3 / 1 / 1，`data-ontology` 归一 `ontology`）；三域行字段集合完全一致且都含全部 `PROGRESS_FIELDS`，`covered_domains=["legal","gov","ontology"]`、`missing_domains=[]`；渲染表为 5 行且三域 score/n_passed/n_criteria 与通过率/得分率同屏可比、不出现「暂无批次」

### Requirement: 某域暂无批次显示「暂无批次」且不阻塞其余两域

当三域中某域没有任何批次（或实读回执行不含 `domain`）时，`buildCrossDomainView` SHALL 为该域保留行并置 `has_batch=false`、`status="no_batch"`、`status_text="暂无批次"`，指标字段 MUST 保持 `null`；渲染 MUST NOT 报错或留白，且 MUST NOT 阻塞其余有批次域的展示；无 `domain` 的批次行 MUST 留在 `unassigned` 不猜域。

#### Scenario: gov 暂无批次时显示「暂无批次」且其余两域照常展示（acc-bench-cross-2）

- **GIVEN** 三域中 `gov` 暂无批次（`legal` 2 批与 `ontology` 2 批仍在）；另有一份 2026-12-27 实读 `pipeline_list` 6 条回执均无 `domain` 字段
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-cross-domain-view --scenario acc-bench-cross-2`
- **THEN** 退出 0 并输出 `pass us-bench-cross-domain-view.acc-bench-cross-2`：只调 `pipeline_list` 一次；缺域 `gov` 行 `has_batch=false`、`status="no_batch"`、`status_text="暂无批次"`（等于 `NO_BATCH_TEXT`）、`batch_id / score / max_score / n_passed / n_criteria / pass_rate / score_rate / latest_batch` 全为 `null`；`missing_domains=["gov"]`、`covered_domains=["legal","ontology"]`；`legal #14`（0/2）与 `ontology #13`（3/3）照常展示；渲染表含 `| 政务 | 暂无批次 | - | - | - | - | - | - |` 与其余两域完整行；实读无 `domain` 回执下三域全部显示「暂无批次」（表内 3 处）、`unassigned_count=6`、`missing_domains=["legal","gov","ontology"]`

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-cross-domain-view-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/bench.yaml` 的 `us-bench-cross-domain-view` MUST 在 `links.changes` 登记 `bench-cross-domain-view-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-cross-domain-view-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml`
- **THEN** 前者输出 `bench-cross-domain-view-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench.yaml: OK — 10 story(ies), version 12`（exit 0）
