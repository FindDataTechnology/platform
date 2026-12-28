---
lane: fix
stories:
  - us-st-citation-export
---

# Change: serious-text-citation-export-evidence

## Why

`us-st-citation-export`（检索结果可整批导出为可引用的引证清单）的实现已经在 2026-12-27 落地于本仓（sprint-20261227-222603 pkt-035，commit `aabaecf144`）：

- `lib/legal-text-citation-export.js`：把一次检索命中的结果集整批导出为引证清单，逐条含 `provenance`（source/stable_id/as_of）+ 原文摘录 `excerpt` + 检索口径 `search_caliber`（query/文书类型/层级/时效/预设）；条数与命中数一致、声明 total 与实传 hits 不符时拒绝导出（`INCOMPLETE_RESULT_SET`）；出处不可达的条目保留在清单内并明示「出处不可达」；支持 markdown/text/csv/json 渲染，边界声明随产物同行；
- `server/routes/legal-text.js`：`GET/POST /api/legal-text/citations/export` 按检索参数或结果集导出引证清单；
- 测试与探针：`lib/legal-text-citation-export.test.js`、`server/routes/legal-text.test.js`（含真实 loopback HTTP 导出）、`scripts/test-serious-text-stories.mjs` 的 `us-st-citation-export.acc-st-export-1|2` 两条场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的导出行为，也不把故事状态手改为 verified。

## Stories

- `us-st-citation-export` — 检索结果可整批导出为可引用的引证清单（r-lawyer / r-agent）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-st-export-1` / `acc-st-export-2` 到可复跑探针 `scripts/test-serious-text-stories.mjs --story us-st-citation-export --scenario acc-st-export-1|2`。
2. 新增 `specs/serious-text-citation-export-evidence/spec.md` 规格增量，锁住整批导出、出处不可达保留与探针可执行证据口径。
3. `product-blueprints/serious-text.yaml`：为 `us-st-citation-export` 登记 `links.changes: [serious-text-citation-export-evidence]`，蓝图 version 8→9 并追加 history v9（故事正文与 `status: draft` 保持不变）。

## 判据口径

- `acc-st-export-1`：以「合同」+ `preset=effective-only` 检索返回 3 条带出处的命中，整批导出后 `total`/`items.length` 与命中数一致（`complete=true`），逐条含出处三件套（source/stable_id/as_of）+ 原文摘录 + 检索口径（query「合同」、validity=effective、描述含查询词），条目顺序与 stable_id 与命中逐一对应；Markdown 渲染含 `出处：` / `原文摘录：` / `检索口径：` 与每条 stable_id+原文摘录，不静默丢条。
- `acc-st-export-2`：将其中 1 条结果标为出处不可达（`checkSource` 返回 `{reachable:false, reason:"源站不可达"}`）后导出，清单仍保留全部 3 条（不剔除），`unreachable_count=1`，该条 `source_status.reachable=false` 且 `label` 明示「出处不可达」，仍保留出处与原文摘录，Markdown 渲染产物同样明示「出处不可达」并保留该条 stable_id。
- 另有 `node --test lib/legal-text-citation-export.test.js lib/legal-text-citation-validity.test.js server/routes/legal-text.test.js` 全绿，其中 `server/routes/legal-text.test.js` 覆盖真实 loopback HTTP 的 `POST/GET /api/legal-text/citations/export`。

## Non-goals

- 不改 `lib/legal-text-citation-export.js` / `server/routes/legal-text.js` 的运行时行为，不重实现引证导出；
- 不改 `product-blueprints/serious-text.yaml` 的故事正文与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改 `us-st-citation-validity` 等其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-text-citation-export-evidence/*`、`product-blueprints/serious-text.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-text-stories.mjs`（`us-st-citation-export.acc-st-export-1|2`）。