---
lane: fix
stories:
  - us-st-similar-case
---

# Change: serious-text-similar-case-evidence

## Why

`us-st-similar-case`（类案检索——按事实要点找相似判决）的实现已经在 2026-12-28 落地于本仓（sprint-20261228-050725 pkt-055，commit `74f96095a2`）：

- `lib/legal-text-similar-case.js`：按一段事实描述在裁判文书（`doc_type === "case"`）里检索相似判决；中文按二元组 + 英文/数字按词切分事实要点词，相似度 = 命中的要点词比例；每条命中带 `similarity`（含 `matched_segments` 命中的事实段、段落号、稳定锚点 `<stable_id>#pN`、命中词、`basis` 文字依据）与 `provenance` 三件套（source/stable_id/as_of）及可回链 `citations`；低于阈值（0.25）或命中要点词少于下限（2 个）的文书被排除且不在响应里泄露；零命中返回 `NO_SIMILAR_CASES` / `NO_CASE_DOCUMENTS` 空态并说明候选数、最高分与阈值，不放宽标准硬凑；空白事实描述抛 `INVALID_QUERY`；
- `server/routes/legal-text.js`：`GET/POST /api/legal-text/similar-cases`（`?q=|facts=` / `{ query|facts|fact_description }`）；
- 测试与探针：`lib/legal-text-similar-case.test.js`、`server/routes/legal-text.test.js`（含真实 loopback HTTP 检索与空态）、`scripts/test-serious-text-stories.mjs` 的 `us-st-similar-case.acc-st-similar-1|2` 两条场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的类案检索行为，也不把故事状态手改为 verified。

## Stories

- `us-st-similar-case` — 类案检索——按事实要点找相似判决（r-lawyer / r-agent）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-st-similar-1` / `acc-st-similar-2` 到可复跑探针 `scripts/test-serious-text-stories.mjs --story us-st-similar-case --scenario acc-st-similar-1|2`。
2. 新增 `specs/serious-text-similar-case-evidence/spec.md` 规格增量，锁住相似度依据、出处、不混入不相似结果与空态说明口径。
3. `product-blueprints/serious-text.yaml`：为 `us-st-similar-case` 登记 `links.changes: [serious-text-similar-case-evidence]`，蓝图 version 9→10 并追加 history v10（故事正文与 `status: draft` 保持不变）。

## 判据口径

- `acc-st-similar-1`：以买卖合同违约事实描述检索，命中 `case:sample:contract-breach`（score ≥ 阈值 0.25），每条命中都是 `doc_type=case` 的裁判文书，带 `similarity.basis` 与 `matched_segments`（原文子串、1-based 段落号、锚点 `<stable_id>#pN`、命中要点词）及出处三件套；不相似的 `case:sample:penalty-review` / `case:sample:old-contract` 与法条/政务文本不出现在响应中；另一条行政处罚事实只命中 `case:sample:penalty-review`。
- `acc-st-similar-2`：以无关事实「交通事故人身损害赔偿」检索返回 `total=0`、`hits=[]` 与 `NO_SIMILAR_CASES` 空态，`empty_state.message` / `basis` 说明候选数、最高分与阈值并声明「未放宽标准硬凑」，响应不泄露被排除文书的标识/标题；单个泛词「合同」同样零命中不硬凑；语料无裁判文书时返回 `NO_CASE_DOCUMENTS` 且不拿法条/政务文本凑数。
- 另有 `node --test lib/legal-text-similar-case.test.js server/routes/legal-text.test.js` 45 条全绿，其中 `server/routes/legal-text.test.js` 覆盖真实 loopback HTTP 的 `GET /api/legal-text/similar-cases` 命中与空态。

## Non-goals

- 不改 `lib/legal-text-similar-case.js` / `server/routes/legal-text.js` 的运行时行为，不重实现类案检索；
- 不改 `product-blueprints/serious-text.yaml` 的故事正文与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改 `us-st-cite-graph` 等其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-text-similar-case-evidence/*`、`product-blueprints/serious-text.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-text-stories.mjs`（`us-st-similar-case.acc-st-similar-1|2`）。