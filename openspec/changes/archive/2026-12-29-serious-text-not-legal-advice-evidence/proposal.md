---
lane: fix
stories:
  - us-st-not-legal-advice
---

# Change: serious-text-not-legal-advice-evidence

## Why

`us-st-not-legal-advice`（结果自带「不是法律意见」边界声明）的实现已经在 2026-12-29 落地于本仓（sprint-20261229-000715 pkt-109，commit `06f33fed22`）：

- `lib/legal-text-boundary.js`：共享边界声明模块，导出 `DISCLAIMER`（「检索结果不是法律意见；引用前需人工复核」）、可机读 `BOUNDARY`（`not_legal_advice: true` / `requires_human_review: true` / `disclaimer`）与 `boundaryDeclaration()` 副本函数，供检索、类案检索、引证清单导出与回访四处共用，避免文案漂移与循环依赖；
- `lib/legal-text-caliber.js`：`searchLegalText` 每次返回的结果信封（命中、口径零命中、超末页空页）带顶层 `disclaimer` 与可机读 `boundary`（`not_legal_advice` / `requires_human_review` / `disclaimer`）字段；
- `lib/legal-text-similar-case.js`：`searchSimilarCases` 的结果信封（命中与 `NO_SIMILAR_CASES` / `NO_CASE_DOCUMENTS` 空态）同样带 `disclaimer` 与 `boundary`，覆盖「任一次检索返回」；
- `lib/legal-text-citation-export.js`：`DISCLAIMER` 从 `legal-text-boundary` 复用并 re-export；`exportCitationList` 信封增加 `boundary`；`renderCitationList` 的 markdown/text/json 保留声明，CSV 渲染新增「边界声明」列并把声明写入每条引证行，使声明随产物同行、导出后不丢失；
- `lib/legal-text-citation-validity.js`：回访产物信封增加 `boundary` 可机读字段；CSV 渲染新增「边界声明」列并在每条回访行内写入声明；
- `server/routes/legal-text.js`：检索 / 类案检索 / 导出 / 回访路由经 `...result` / `...exported` 展开直接带出 `disclaimer` 与 `boundary` 字段；
- 测试与探针：`lib/legal-text-caliber.test.js`、`lib/legal-text-similar-case.test.js`、`lib/legal-text-citation-export.test.js`、`lib/legal-text-citation-validity.test.js`、`server/routes/legal-text.test.js`（含真实 loopback HTTP 的检索 / 类案检索 / 导出路由边界声明断言）、`scripts/test-serious-text-stories.mjs` 的 `us-st-not-legal-advice.acc-st-nla-1|2` 两条场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的边界声明行为，也不把故事状态手改为 verified。

## Stories

- `us-st-not-legal-advice` — 结果自带「不是法律意见」边界声明（r-lawyer / r-researcher）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-st-nla-1` / `acc-st-nla-2` 到可复跑探针 `scripts/test-serious-text-stories.mjs --story us-st-not-legal-advice --scenario acc-st-nla-1|2`。
2. 新增 `specs/serious-text-not-legal-advice-evidence/spec.md` 规格增量，锁住检索/类案检索信封的可机读边界声明、引证清单导出后声明随产物同行不丢失、以及探针可执行证据口径。
3. `product-blueprints/serious-text.yaml`：为 `us-st-not-legal-advice` 登记 `links.changes: [serious-text-not-legal-advice-evidence]`，蓝图 version 12→13 并追加 history v13（故事正文与 `status: draft` 保持不变）。

## 判据口径

- `acc-st-nla-1`：对默认语料发起 4 次检索调用——`searchLegalText` 命中（query=合同, preset=effective-only）、`searchLegalText` 命中（query=第一百零七条）、`searchLegalText` 零命中（query=不存在的检索词xyz）、`searchSimilarCases` 类案命中（买卖合同违约事实描述）；逐一断言结果信封顶层 `disclaimer === DISCLAIMER`（含「不是法律意见」「人工复核」）、`boundary.not_legal_advice === true`、`boundary.requires_human_review === true`、`boundary.disclaimer === DISCLAIMER`，且 JSON 序列化再解析后 `boundary.not_legal_advice` / `boundary.requires_human_review` 仍为 `true`。
- `acc-st-nla-2`：对 `searchLegalText`（query=合同, preset=effective-only）的命中结果调用 `exportCitationList` 导出引证清单：导出信封 `disclaimer === DISCLAIMER` 且 `boundary.not_legal_advice === true` / `boundary.requires_human_review === true`；`renderCitationList` 的 markdown / text / csv / json 四种渲染产物均包含 `DISCLAIMER` 全文；CSV 表头含「边界声明」列且每条数据行内均含 `DISCLAIMER`；JSON 解析后 `boundary.not_legal_advice` / `boundary.requires_human_review` 仍为 `true`。
- 另有 `node --test lib/legal-text-caliber.test.js lib/legal-text-similar-case.test.js lib/legal-text-citation-export.test.js lib/legal-text-citation-validity.test.js` 44 条全绿，`node --test server/routes/legal-text.test.js` 41 条全绿（含真实 loopback HTTP 的 `/api/legal-text/search`、类案检索与导出路由边界声明测试）。

## Non-goals

- 不改 `lib/legal-text-boundary.js` / `lib/legal-text-caliber.js` / `lib/legal-text-similar-case.js` / `lib/legal-text-citation-export.js` / `lib/legal-text-citation-validity.js` / `server/routes/legal-text.js` 的运行时行为，不重实现边界声明；
- 不改 `product-blueprints/serious-text.yaml` 的故事正文与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-text-not-legal-advice-evidence/*`、`product-blueprints/serious-text.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-text-stories.mjs`（`us-st-not-legal-advice.acc-st-nla-1|2`）与既有单测。