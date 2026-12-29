---
lane: fix
stories:
  - us-bench-cross-domain-view
---

# Change: bench-cross-domain-view-evidence

## Why

`us-bench-cross-domain-view`（三域评测进度一表对比）的实现已在本仓落地：`lib/bench-cross-domain-view.js` 提供纯函数 `buildCrossDomainView` / `renderCrossDomainTable`（schema `bench-cross-domain-view/v1`，固定三域行 `legal / gov / ontology`、同一套 `PROGRESS_FIELDS` 字段口径，每域取 `created_at` 倒序最新一批展示 `score / n_passed / n_criteria` 并派生 `pass_rate / score_rate`；某域无批次时 `status="no_batch"`、`status_text="暂无批次"`、指标为 `null` 且不阻塞其余两域；隔离账本默认排除隔离批次并注明）；`lib/bench-pipeline-client.js` 的 `crossDomainViewFromPipeline` 经知验台 MCP `pipeline_list` 取数后交给它，`server/bench-ops-mcp.js` 暴露 `bench_cross_domain_view` 工具。单测 `test/bench-cross-domain-view.test.mjs`（13 条）已覆盖最新批次选择、字段一致、缺域「暂无批次」、未知/无 domain 进 `unassigned` 不猜域、隔离/撤销联动、MCP 客户端与错误信封。

但 `product-blueprints/bench.yaml` 的 `us-bench-cross-domain-view` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描（`lib/goal-loop-scanner.js`）因此仍把它列为 story gap（`linked changes: (none)`、`无活跃/已归档载体 change（acceptance 2 条）`）；`scripts/test-bench-stories.mjs` 此前也没有该故事的两条场景判据。

本 change 只做验收收口：为两条 Given/When/Then 场景补可复跑判据、建立 story-evidence change 并登记 `links.changes`，不重复实现三域对比视图，不改既有实现口径，也不把故事 `status` 手改为 verified。

## Stories

- `us-bench-cross-domain-view` — 评测与研究者希望在同一个视图里对比法律、政务、数据本体三域的最新批次得分与通过率，资源投入时能看哪个域评测覆盖最薄弱，优先补齐。

## What Changes

1. `scripts/test-bench-stories.mjs` 新增 `us-bench-cross-domain-view.acc-bench-cross-1` 与 `us-bench-cross-domain-view.acc-bench-cross-2` 两条可复跑判据：经 `lib/bench-pipeline-client.js` 的真实客户端 `crossDomainViewFromPipeline` 走完整 MCP 握手（initialize → notifications/initialized → tools/call `pipeline_list`，脚本化传输，不联网），由 `lib/bench-cross-domain-view.js` 的 `buildCrossDomainView` / `renderCrossDomainTable` 产出对比视图与文本表：
   - `acc-bench-cross-1`：以 2026-12-27 实读 `pipeline_list` 行形状 + `domain` 标识的三域夹具（`legal` #11/#14、`gov` #12、`ontology` #13（`data-ontology` 活键）/#15，每条批次行均含 `domain`）驱动 → 断言实际调用 `pipeline_list(limit=20)`；视图 schema `bench-cross-domain-view/v1`、`fields` 等于 `PROGRESS_FIELDS`；三域行顺序 `legal / gov / ontology`（标签 法律/政务/数据本体）；每域按 `created_at` 倒序取最近一批：`legal #14`（0/2，n_passed 0、n_criteria 2，pass_rate 0、score_rate 0）、`gov #12`（4/5，4/5，0.8/0.8）、`ontology #13`（3/3，3/3，1/1，`data-ontology` 归一 `ontology` 且比 #15 新）；三域行字段集合完全一致且都含全部 `PROGRESS_FIELDS`，`latest_batch.id===batch_id` 且 `latest_batch.domain===domain`，`covered_domains` 三域齐全、`missing_domains=[]`；`renderCrossDomainTable` 输出 5 行（表头+分隔+三域三行）且每域 score/n_passed/n_criteria 与通过率/得分率同屏可比、不出现「暂无批次」。
   - `acc-bench-cross-2`：以去掉 `gov` 批次的三域行（其余 `legal` 2 批与 `ontology` 2 批仍在）驱动 → 断言只调 `pipeline_list` 一次；`gov` 行 `has_batch=false`、`status="no_batch"`、`status_text="暂无批次"`（等于 `NO_BATCH_TEXT`）、`batch_id / score / max_score / n_passed / n_criteria / pass_rate / score_rate / latest_batch` 全为 `null`；`missing_domains=["gov"]`、`covered_domains=["legal","ontology"]`；其余两域仍照常展示（`legal #14` 0/2、`ontology #13` 3/3）；渲染表政务行显示 `| 政务 | 暂无批次 | - | - | - | - | - | - |` 且法律/数据本体两行完整；再以 2026-12-27 实读 `pipeline_list` 回执 6 条（无 `domain` 字段）驱动，断言三域全部如实显示「暂无批次」（表内 3 处）、6 条全部留在 `unassigned` 不猜域、`missing_domains` 三域齐全，不报错不空白。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（`us-bench-cross-domain-view.acc-bench-cross-1` / `acc-bench-cross-2`），target 指向 `node scripts/test-bench-stories.mjs --story us-bench-cross-domain-view --scenario <id>`，expect 为 `pass`。
3. 新增 `specs/bench-cross-domain-view-evidence/spec.md` 规格增量：锁定两场景判据口径与声明/蓝图双侧登记。
4. `product-blueprints/bench.yaml`：为 `us-bench-cross-domain-view` 登记 `links.changes: [bench-cross-domain-view-evidence]`，version 11→12、updated 2026-12-29 并追加 history v12；故事正文、验收文本与 `status: draft` 保持不变（不手改 verified）。

## 判据口径

- `node scripts/test-bench-stories.mjs --story us-bench-cross-domain-view --scenario acc-bench-cross-1` → `pass us-bench-cross-domain-view.acc-bench-cross-1: ...`（exit 0）：三域批次行（含 `domain`）经真实客户端 MCP 握手，三域最近各一批同屏展示 `score / n_passed / n_criteria` 与派生比率，字段集完全一致。
- `node scripts/test-bench-stories.mjs --story us-bench-cross-domain-view --scenario acc-bench-cross-2` → `pass us-bench-cross-domain-view.acc-bench-cross-2: ...`（exit 0）：缺域 `gov` 显示「暂无批次」且指标全 `null`，其余两域照常展示；2026-12-27 实读无 `domain` 回执下三域全部如实「暂无批次」、6 条留在 `unassigned`。
- `node --test test/bench-cross-domain-view.test.mjs` → 全绿（13 条）。
- `node scripts/check-story-acceptance-decl.mjs bench-cross-domain-view-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → `OK — 10 story(ies), version 12`。
- `openspec validate bench-cross-domain-view-evidence --strict` → valid。

## 诚实边界

- 2026-12-27 实读 `pipeline_list` 6 条回执均无 `domain` 字段；三域带 `domain` 的行是按实读行形状派生的夹具，不是新的三域并列真实回执。故事验收文本中「今天只有 demo.expected 样例与注解 brief，无真实三域并列回执」的事实未变；上游 `pipeline_list` 行落 `domain` 后需以新的带日期真实回执复核本判据。故事 `status` 由 Tide gate/verdict 按场景证据结算（本 change 保持 `draft`）。
- 两条判据经脚本化 MCP 传输驱动本仓真实客户端与纯函数（不联网、不连真实网关），不伪造外部回执。

## Non-goals

- 不改 `lib/bench-cross-domain-view.js`、`lib/bench-pipeline-client.js`、`server/bench-ops-mcp.js` 的实现与判定口径；
- 不改 `product-blueprints/bench.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文；
- 不联网调用真实知验台 MCP，不伪造带 `domain` 的真实回执，不重复实现其他 bench 故事。

## Impact

- 测试：`scripts/test-bench-stories.mjs`（+2 条场景判据，其余 bench 故事判据保持通过）。
- 文档/规格：`openspec/changes/bench-cross-domain-view-evidence/*`、`product-blueprints/bench.yaml`（links + version 11→12 + history v12）。
