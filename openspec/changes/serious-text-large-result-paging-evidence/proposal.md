---
lane: fix
stories:
  - us-st-large-result-paging
---

# Change: serious-text-large-result-paging-evidence

## Why

`us-st-large-result-paging`（大结果集分页可翻，总量可见）的实现已经在 2026-12-29 落地于本仓（sprint-20261229-000715 pkt-096，commit `059bf27ccc`）：

- `lib/legal-text-caliber.js`：`searchLegalText` 支持 `page`（从 1 起）/ `page_size`（默认 20、硬上限 `MAX_PAGE_SIZE=100`，超过封顶）分页，`normalizePagination` 接受 `page_no`/`pageNo`/`pageSize`/`limit`/`per_page`/`perPage` 别名并对非法取值抛 `LegalTextCaliberError INVALID_PAGINATION`；`total` 恒为口径过滤后的全部命中数（不随页变化），返回 `page`/`page_size`/`total_pages`/`has_more`；每页条目数稳定于生效的单页上限；超出末页的页码返回 `hits=[]`、`conclusions=[]`、`empty_state=null` 且不报错、不改 `total`/`total_pages`；页内按 `stable_id` 切片，页间不重复；
- `server/routes/legal-text.js`：`GET/POST /api/legal-text/search` 透传分页参数（含别名）并把 `INVALID_PAGINATION` 映射 400（带 `field`）；现查现导 `searchAllForExport` 按 `MAX_PAGE_SIZE` 逐页取回全量并合并，不被 `/search` 单页上限截断；
- 测试与探针：`lib/legal-text-caliber.test.js`（3 条分页单测）、`server/routes/legal-text.test.js`（4 条路由测试，含 GET/POST 分页、超末页 200 空页、400 `INVALID_PAGINATION`、现查现导全量 12 条、真实 loopback HTTP 逐页取回与超末页空页）、`scripts/test-serious-text-stories.mjs` 的 `us-st-large-result-paging.acc-st-pg-1|2` 两条场景探针。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的分页行为，也不把故事状态手改为 verified。

## Stories

- `us-st-large-result-paging` — 大结果集分页可翻，总量可见（r-researcher / r-agent）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-st-pg-1` / `acc-st-pg-2` 到可复跑探针 `scripts/test-serious-text-stories.mjs --story us-st-large-result-paging --scenario acc-st-pg-1|2`。
2. 新增 `specs/serious-text-large-result-paging-evidence/spec.md` 规格增量，锁住逐页取回（每页条目数稳定于上限、总量字段不变、页间无重复 `stable_id`）、超出末页返回空页且不报错不改总量（`empty_state=null` 不伪装口径零命中）、以及探针可执行证据口径。
3. `product-blueprints/serious-text.yaml`：为 `us-st-large-result-paging` 登记 `links.changes: [serious-text-large-result-paging-evidence]`，蓝图 version 14→15 并追加 history v15（故事正文与 `status: draft` 保持不变）。

## 判据口径

- `acc-st-pg-1`：在 12 条命中（全部为现行有效法条）的 `paging-sample` 语料上以 `page_size=4` 逐页取回第 1–3 页：每页 `hits.length=4`、`conclusions.length=4`、`page/page_size/total_pages` 与请求一致（`total_pages=3`）、`has_more` 逐页为 true/true/false；`total` 每页均为 12（不随页变化）；三页合计 12 条且 `stable_id` 无重复、覆盖全部命中。
- `acc-st-pg-2`：同一 12 条语料 `page_size=4` 先取第 1 页得到 `total=12`、`total_pages=3`；请求超出末页的第 8 页不抛错，返回空页（`hits=[]`、`conclusions=[]`）、`total` 仍为 12、`total_pages` 仍为 3、`page=8`、`page_size=4`、`has_more=false`、`empty_state=null`。
- 另有 `node --test lib/legal-text-caliber.test.js server/routes/legal-text.test.js` 59 条全绿，其中 `server/routes/legal-text.test.js` 覆盖 GET/POST `/api/legal-text/search` 分页、超出末页 200 空页与非法分页 400 `INVALID_PAGINATION`、现查现导全量 12 条以及真实 loopback HTTP 逐页取回与超末页空页。

## Non-goals

- 不改 `lib/legal-text-caliber.js` / `server/routes/legal-text.js` 的运行时行为，不重实现分页；
- 不改 `product-blueprints/serious-text.yaml` 的故事正文与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-text-large-result-paging-evidence/*`、`product-blueprints/serious-text.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-text-stories.mjs`（`us-st-large-result-paging.acc-st-pg-1|2`）与既有单测。