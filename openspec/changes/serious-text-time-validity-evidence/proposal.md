---
lane: fix
stories:
  - us-st-time-validity
---

# Change: serious-text-time-validity-evidence

## Why

`us-st-time-validity`（按时间效力筛选——只取现行有效的条文）的实现已经在 2026-12-28 落地于本仓（sprint-20261228-050725 pkt-062，commit `5c313d9ff9`）：

- `lib/legal-text-caliber.js`：语料可含同一法条的多历史版本（`version_group` / `effective_from` / `effective_to` / `superseded_by` / `version_label`）；`resolveVersionStates` 按版本组判定现行版本（同组多条 `effective` 时取生效起始日最新者，过期区间不当作现行有效）；`searchLegalText` 在「仅现行有效」（`preset=effective-only` 或 `validity=effective`，亦接受中文口径别名「仅现行有效」）下只回现行版本，并在每条命中显式输出效力状态字段（`validity_status` / `validity_label` / `validity_known` / `caliber.validity` / `caliber.validity_label`）与版本字段（`is_current` / `version_status` / `is_historical`）；默认隐藏同组被替代的历史版本，显式 `include_historical=true` 时取回历史版本并标注 `effective_from` / `effective_to` / `effective_interval.label` 与 `superseded_by`；未标注效力状态（缺 `validity` 或空白）归一化为 `unknown`（「效力未知」），`validity_known=false`、`is_current=false`，绝不被「仅现行有效」命中，而是计入 `excluded_by_caliber`；非法 `include_historical` 取值抛 `INVALID_FILTER`。
- `server/routes/legal-text.js`：`GET/POST /api/legal-text/search` 透传 `validity` / `preset` / `include_historical` 并在响应 `include_historical` 字段回显；非法 `include_historical` 返回 400（`field=include_historical`）。
- 测试与探针：`lib/legal-text-caliber.test.js`（us-st-time-validity 多版本/未知效力/生效区间用例）、`server/routes/legal-text.test.js`（GET/POST 与真实 loopback HTTP 的 `include_historical` 与「效力未知」用例）、`scripts/test-serious-text-stories.mjs` 的 `us-st-time-validity.acc-st-validity-1|2` 两条场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的按时间效力筛选行为，也不把故事状态手改为 verified。

## Stories

- `us-st-time-validity` — 按时间效力筛选——只取现行有效的条文（r-lawyer）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-st-validity-1` / `acc-st-validity-2` 到可复跑探针 `scripts/test-serious-text-stories.mjs --story us-st-time-validity --scenario acc-st-validity-1|2`。
2. 新增 `specs/serious-text-time-validity-evidence/spec.md` 规格增量，锁住多历史版本筛选、显式效力状态字段、`include_historical` 取回与生效区间标注、「效力未知」不默认现行有效的口径，以及探针证据与双侧登记约束。
3. `product-blueprints/serious-text.yaml`：为 `us-st-time-validity` 登记 `links.changes: [serious-text-time-validity-evidence]`，蓝图 version 16→17 并追加 history v17（故事正文与 `status: draft` 保持不变）。

## 判据口径

- `acc-st-validity-1`：同一法条 1999 版（`validity=repealed`、`effective_from=1999-10-01`、`effective_to=2021-01-01`）与 2021 版（`validity=effective`、`effective_from=2021-01-01`）共用一个 `version_group`；以 `preset=effective-only` 检索「合同」只返回现行版本 `statute:demo:1:v2021`（`total=1`），命中显式带 `validity_status=effective` / `validity_label=现行有效` / `caliber.validity=effective` / `is_current=true`；显式 `include_historical=true` 取回 2 个版本，历史版本 `statute:demo:1:v1999` 标 `is_historical=true` / `version_status=historical` 并带 `effective_from=1999-10-01`、`effective_to=2021-01-01` 与 `effective_interval.label="1999-10-01 至 2021-01-01"`，现行版本区间为 `2021-01-01` 起。
- `acc-st-validity-2`：语料中某条故意不写 `validity`（另一条写 `effective`）；普通检索仍返回该条并标 `validity_status=unknown` / `validity_label=效力未知` / `caliber.validity_label=效力未知` / `validity_known=false` / `is_current=false`；以 `preset=effective-only` 检索只命中现行有效那 1 条，不混入效力未知条目且 `excluded_by_caliber>=1`。

## Non-goals

- 不改 `lib/legal-text-caliber.js` / `server/routes/legal-text.js` / `scripts/test-serious-text-stories.mjs` 的运行时代码与判据，不重实现时间效力筛选；
- 不改 `product-blueprints/serious-text.yaml` 的故事正文与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改其他故事的载体状态与历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-text-time-validity-evidence/*`、`product-blueprints/serious-text.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-text-stories.mjs`（`us-st-time-validity.acc-st-validity-1|2`）与单测 `lib/legal-text-caliber.test.js`、`server/routes/legal-text.test.js`。