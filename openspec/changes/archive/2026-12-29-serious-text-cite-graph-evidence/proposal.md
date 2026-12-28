---
lane: fix
stories:
  - us-st-cite-graph
---

# Change: serious-text-cite-graph-evidence

## Why

`us-st-cite-graph`（条文之间的引证关系可追溯）的实现已经在 2026-12-29 落地于本仓（sprint-20261229-000715 pkt-067，commit `dba37de9a9`）：

- `lib/legal-text-cite-graph.js`：`queryCitationGraph` 从一条条文出发返回正向 `cites`（该条文引用的条文）与反向 `cited_by`（引用它的条文），每条带出处 `provenance` 三件套（source/stable_id/as_of）；被引条文不在语料时仍保留在 `cites` 内并标 `label=目标不在语料`、`target_missing=true`、`status=target_missing`，同时置 `complete=false`、`missing_targets` 与 `warnings` 非空，不回退成「无引用」冒充完整图；查询条文本身不在语料时 `found=false` 并同样标「目标不在语料」；引证边来自语料显式声明（citations/cites/references/cited_provisions）与正文《法规名》第X条引用两路并去重（显式声明优先）；`buildCitationGraph` 提供全量边审计；
- `server/routes/legal-text.js`：`GET /api/legal-text/citations/graph?stable_id=&direction=both|forward|reverse` 只读查询，缺标识/非法方向映射 400 `INVALID_QUERY`，查询条文不在语料映射 404 `CITATION_TARGET_MISSING` 并保留 `found=false` 与「目标不在语料」标注；
- 测试与探针：`lib/legal-text-cite-graph.test.js`（10 条单测）、`server/routes/legal-text.test.js`（含 GET 正反向、缺失目标、400/404 与真实 loopback HTTP + 真盘语料文件端到端测试）、`scripts/test-serious-text-stories.mjs` 的 `us-st-cite-graph.acc-st-graph-1|2` 两条场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的引证图查询行为，也不把故事状态手改为 verified。

## Stories

- `us-st-cite-graph` — 条文之间的引证关系可追溯（r-researcher / r-lawyer）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-st-graph-1` / `acc-st-graph-2` 到可复跑探针 `scripts/test-serious-text-stories.mjs --story us-st-cite-graph --scenario acc-st-graph-1|2`。
2. 新增 `specs/serious-text-cite-graph-evidence/spec.md` 规格增量，锁住正向/反向引证与出处、缺失目标「目标不在语料」保留且 `complete=false`、以及探针可执行证据口径。
3. `product-blueprints/serious-text.yaml`：为 `us-st-cite-graph` 登记 `links.changes: [serious-text-cite-graph-evidence]`，蓝图 version 10→11 并追加 history v11（故事正文与 `status: draft` 保持不变）。

## 判据口径

- `acc-st-graph-1`：在默认语料副本上为 `statute:admin-penalty-law:32` 附加显式引证 `statute:civil-code:577`、为 `case:sample:contract-breach` 正文附加《中华人民共和国民法典》第五百七十七条引用，`queryCitationGraph` 正向查询返回恰好 1 条被引条文 `statute:civil-code:577`（标「在语料」，带 `provenance` 三件套 source/stable_id/as_of，`complete=true`）；反向查询 `statute:civil-code:577` 列出引用方 `statute:admin-penalty-law:32` 与 `case:sample:contract-breach`，每条引用方均带出处三件套。
- `acc-st-graph-2`：为 `case:sample:penalty-review` 附加指向 `statute:absent:999` 的引证，查询其引证关系时 `cites` 保留 1 条且标 `label=目标不在语料`、`target_missing=true`、`found_in_corpus=false`，响应 `complete=false`、`missing_targets` 列出该条、`warnings` 含「目标不在语料」，不回退成空 `cites` 冒充完整图。
- 另有 `node --test lib/legal-text-cite-graph.test.js server/routes/legal-text.test.js` 51 条全绿，其中 `server/routes/legal-text.test.js` 覆盖真实 loopback HTTP + 真盘临时语料文件的 `GET /api/legal-text/citations/graph` 正反向与缺失目标查询。

## Non-goals

- 不改 `lib/legal-text-cite-graph.js` / `server/routes/legal-text.js` 的运行时行为，不重实现引证图查询；
- 不改 `product-blueprints/serious-text.yaml` 的故事正文与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-text-cite-graph-evidence/*`、`product-blueprints/serious-text.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-text-stories.mjs`（`us-st-cite-graph.acc-st-graph-1|2`）。