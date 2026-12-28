---
lane: fix
stories:
  - us-st-saved-search
---

# Change: serious-text-saved-search-evidence

## Why

`us-st-saved-search`（检索式可保存复用并分享给同事）的实现已经在 2026-12-29 落地于本仓（sprint-20261229-000715 pkt-120，commit `35d9992ede280a40e4570a0300e7e8848e70f4d5`）：

- `lib/legal-text-saved-search.js`：检索式存储与纯逻辑——`createSavedSearchStore` 进程内内存存储；`normalizeSavedSearchConditions` 归一化 `query` + 文书口径（`doc_type` / `level` / `validity` / `preset`，复用 `legal-text-caliber` 的 `normalizeCaliber`，别名「法条」「国家级」「仅现行有效」与代码归一为同一条件指纹）+ 历史版本开关（`include_historical`）+ 分页（`page` / `page_size`），并生成 `conditions_fingerprint`；`saveSavedSearch` 按名称全局唯一保存并命名（同 owner 同名覆盖升修订 `revision+1`，跨 owner 同名 409 `SAVED_SEARCH_NAME_TAKEN`，非法名称/口径/分页 400）；`getSavedSearch` / `listSavedSearches` 按 owner 或被共享账号可见；`replaySavedSearch` 用保存时归一化条件原样调用 `searchLegalText`，返回 `replay.exact_conditions` 指纹比对，翻页重放可指定 `page` 但不改保存条件；`shareSavedSearch` / `unshareSavedSearch` 仅 owner 可共享/收回，收回后立即失权；`authorizeSavedSearchAccess` / `getSavedSearch` / `replaySavedSearch` 对无权限账号抛 `SAVED_SEARCH_FORBIDDEN`（status 403），错误对象与拒绝事件只含 `code` / `message` / `actor` / `at` / `saved_search_id`，绝不带 `query` / `caliber` / `conditions` / `hits` / `saved_search`；`listSavedSearchRejections` 可按 actor / saved_search_id / reason / 时间窗查拒绝事件，事件同样不含检索条件全文；
- `server/routes/legal-text.js`：挂出 `/api/legal-text/saved-searches` 系列 REST 面——`POST/GET /api/legal-text/saved-searches`（保存命名/列表）、`GET /api/legal-text/saved-searches/rejections`（拒绝事件）、`GET /api/legal-text/saved-searches/:name`（按名读取）、`POST /api/legal-text/saved-searches/:name/replay`（按名重放，先过既有 `credentialGate`）、`POST /api/legal-text/saved-searches/:name/share`、`POST /api/legal-text/saved-searches/:name/unshare`；`sendError` 映射 `SavedSearchError`（403/404/409/400/500），`SAVED_SEARCH_FORBIDDEN` 响应绝不带 `value` / 条件 / 结果；
- 测试与探针：`lib/legal-text-saved-search.test.js`（7 条单测）、`server/routes/legal-text.test.js`（3 条路由测试，含真实 loopback HTTP 的保存/重放/无权限 403 不泄露条件测试）、`scripts/test-serious-text-stories.mjs` 的 `us-st-saved-search.acc-st-saved-1|2` 两条蓝图验收场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的保存/重放/访问控制行为，也不把故事状态手改为 verified。

## Stories

- `us-st-saved-search` — 检索式可保存复用并分享给同事（r-lawyer / r-ops）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-st-saved-1` / `acc-st-saved-2` 到可复跑探针 `scripts/test-serious-text-stories.mjs --story us-st-saved-search --scenario acc-st-saved-1|2`。
2. 新增 `specs/serious-text-saved-search-evidence/spec.md` 规格增量，锁住保存命名后按名重放同口径（含文书口径/历史开关/分页与条件指纹）、共享后同事按名调用同一检索、无权限账号 403 明确拒绝且不返回结果不泄露条件全文、以及探针可执行证据口径。
3. `product-blueprints/serious-text.yaml`：为 `us-st-saved-search` 登记 `links.changes: [serious-text-saved-search-evidence]`，蓝图 version 13→14 并追加 history v14（故事正文与 `status: draft` 保持不变）。

## 判据口径

- `acc-st-saved-1`：对默认语料发起一次已调好的检索 `{ query: "合同", doc_type: "法条", level: "国家级", preset: "仅现行有效", include_historical: true }` 作为 baseline；`saveSavedSearch` 命名「合同-法条-现行有效」并保存，断言 `created=true` 且保存条件归一为 `statute` / `national` / `effective` / `effective-only` 且 `include_historical=true`；`replaySavedSearch` 按名重放，断言 `query` / `caliber` / `include_historical` / `total` / 命中 `stable_id` 列表与 baseline 逐条一致、每条 `excerpt` 与 `provenance` 一致、`replay.exact_conditions === true`；owner 把该检索式共享给 `lawyer-b@firm` 后，同事按名重放同样得到相同 `stable_id` 与口径且 `exact_conditions === true`。
- `acc-st-saved-2`：owner 保存含检索词「商业合同违约金调整口径」与 `doc_type=statute` / `validity=effective` / `page_size=5` 的检索式「团队合同口径」；无权限账号 `intern-c@firm` 调用 `replaySavedSearch` 抛 `SAVED_SEARCH_FORBIDDEN`（status 403，message 含「无权调用该检索式」），错误对象序列化后不含检索词/口径/`法条`/`现行有效`，且不带 `hits` / `saved_search` / `conditions`；`getSavedSearch`、`authorizeSavedSearchAccess` 同样拒绝且不泄露条件；`listSavedSearches` 对该账号 `total=0`；拒绝事件可查（≥2 条）且不含条件字段；共享后再收回，原被共享账号按名调用立即再次 403。
- 另有 `node --test lib/legal-text-saved-search.test.js server/routes/legal-text.test.js` 48 条全绿，其中 `server/routes/legal-text.test.js` 覆盖真实 loopback HTTP 的 `POST /api/legal-text/saved-searches`、`POST /api/legal-text/saved-searches/:name/replay` 与无权限 403 不泄露条件断言。

## Non-goals

- 不改 `lib/legal-text-saved-search.js` / `server/routes/legal-text.js` 的运行时行为，不重实现检索式保存/重放/共享；
- 不改 `product-blueprints/serious-text.yaml` 的故事正文与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-text-saved-search-evidence/*`、`product-blueprints/serious-text.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-text-stories.mjs`（`us-st-saved-search.acc-st-saved-1|2`）与既有单测。