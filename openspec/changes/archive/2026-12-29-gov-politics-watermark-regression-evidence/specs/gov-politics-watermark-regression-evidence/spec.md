# Delta for gov-politics-watermark-regression-evidence

## Purpose

锁定 gov-politics 故事 `us-gov-watermark-regression-guard`（水位回退不被当成正常推进吞掉）的两条验收场景口径与可复跑证据边界：以本仓纯函数 `lib/gov-watermark-regression.js` 的 `guardWatermarkRegression` 对比相邻两轮 `fd-info/stream_health` 快照——水位早于上一轮或条目 id 不回指上一轮时标出 `regression` 并并排保留上次高水位（T1/I1）与当前读数；当前 `watermark_published=null` 对照上一轮非空水位判为异常候选并附 `lag_p95_seconds` 与 `consecutive_failures`；用合成契约样例（显式标注 `not_a_receipt`）跑通探针，不伪造 fd-info 实时调用回执，故事保持 `draft`。

## ADDED Requirements

### Requirement: 水位早于上一轮或条目 id 不回指上一轮时标出 regression 并保留上次高水位

`guardWatermarkRegression` SHALL 按 `source` 对比上一轮（或上次高水位快照）与当前 `stream_health` 轮次：当前 `watermark_published` 早于上一轮 T1 时 MUST 给出 `watermark_time_regressed`；当前 `watermark_item_id` 在时间未推进（`<= T1`）时与 I1 不同，或当前行显式链字段不包含 I1 时 MUST 给出 `watermark_item_unlinked`；两者均令该源 `regression=true`、`classification="regression"`。结果 MUST 并排保留 `previous`（T1/I1）与 `current` 并把高水位保持在 T1/I1（`preserved_previous=true`），不得静默覆盖；正常推进 MUST 不误报且更新高水位；非法/零时间戳、缺条目 id 与不可读载荷 MUST fail-closed 给出具名 `gaps`。

#### Scenario: 水位回退与条目链断裂被标出且并排保留上次水位（acc-gov-reg-1）

- **GIVEN** 合成契约样例 `test/fixtures/gov/watermark-regression.json`（`_fixture.not_a_receipt=true`）中上一轮 `cn-gov` 有 `watermark_published=T1=2026-12-04T00:00:00Z` 与 `watermark_item_id=I1=fe660be18facca16f3f5a3c688b4043ad74cba8f`
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-watermark-regression-guard --scenario acc-gov-reg-1`
- **THEN** 退出 0；`watermark_published` 早于 T1 时返回 `regression=true`、`classification="regression"`、`reasons` 含 `watermark_time_regressed`，`previous` 保持 T1/I1、`current` 为更早读数且两者并排，`high_watermark` 保持 T1/I1 且 `preserved_previous=true`；同水位不同条目 id 时返回 `regression=true` 与 `watermark_item_unlinked` 且高水位保持 T1/I1；正常推进负例 `regression=false`、`classification="ok"` 且高水位更新

### Requirement: 当前 watermark_published=null 对照上一轮非空水位判为异常候选并附指标

当前 `watermark_published=null`（如 demo.sample 中的 `govcn`）时，`guardWatermarkRegression` SHALL 把该源判为 `anomaly_candidate=true`、`classification="anomaly_candidate"`（对照上一轮非空水位时 `reasons` 含 `watermark_missing_after_watermark`），MUST NOT 把 `null` 当作 `0` 或 `classification="ok"` 的正常水位；结果 MUST 保持 `current.watermark_published=null` 与 `watermark_published_ms=null`，并把当前行 `lag_p95_seconds` 与 `consecutive_failures` 随异常候选附出；上一轮非空水位 T1/I1 MUST 并排保留并继续作为高水位；`null` 且无上一轮水位时同样 MUST 判为异常候选。

#### Scenario: govcn 当前 null 水位对照上一轮非空水位判异常候选（acc-gov-reg-2）

- **GIVEN** `web/public/domains.json` demo.sample 的 `govcn` 行 `watermark_published=null`（字段形状 :1924-1929），上一轮合成契约样例中 `govcn` 有非空水位 `2026-12-05T21:17:06Z` / `govcn:2026-12-05:doc-0001`
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-watermark-regression-guard --scenario acc-gov-reg-2`
- **THEN** 退出 0；返回 `ok=true`、`anomaly_candidate=true`、`classification="anomaly_candidate"` 且非 `ok`，`reasons` 含 `watermark_missing_after_watermark`；`current.watermark_published=null`（非 0），`lag_p95_seconds=312802713` 与 `consecutive_failures=0` 随行附出；`previous` 与 `high_watermark` 保持上一轮非空 T1/I1；`consecutive_failures` 非零时同样原样附出

### Requirement: 故事场景判据以可复跑探针为证据，合成样例不构成实时回执

`us-gov-watermark-regression-guard` 的两条场景判据 SHALL 由 `node scripts/test-gov-politics-stories.mjs --story us-gov-watermark-regression-guard --scenario acc-gov-reg-1|acc-gov-reg-2` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；`GOV_STORIES_WATERMARK_REGRESSION_FILE` 指向变异副本时判据 MUST 具名报红。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-watermark-regression-evidence` 并检视 `product-blueprints/gov-politics.yaml`
- **THEN** 2 条场景声明 valid；`us-gov-watermark-regression-guard` 的 `links.changes` 含 `gov-politics-watermark-regression-evidence`；样例 `_fixture.not_a_receipt=true` 且故事状态仍为 `draft`（不把合成样例当实时回执标 verified）
