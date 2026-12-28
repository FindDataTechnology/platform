# marketing-verified-value-read Specification

## Purpose

营销情报助手只从已核验且未废弃的概念读取真实数值与高排位来源序列：按实体 code + 概念 + 日期返回带来源的读数，缺数如实留空不插值，派生缺数与来源切换字段显式标注为新增。

## ADDED Requirements

### Requirement: 概念前置闸：仅接受已核验且未废弃概念，拒绝不调用上游

`readMarketValue` 与 `readMarketSeries`（及 `GET /api/solution/marketing/values/read|series`）SHALL 先对照 `list_concepts` 校验概念（数值 id，或按实体类型/实体 code 推断的类型范围精确 code 匹配），仅接受 `verified === true && deprecated !== true` 的概念；未知、未核验、已废弃概念 SHALL 在调用上游前明确拒绝（`status="rejected"`、`reason` 为 `concept_unknown|concept_unverified|concept_deprecated`、`upstream_called=false`、`rows=[]` / `points=[]`），不返回估算值、也不静默改用其他概念；同一 code 匹配多概念 SHALL 返回 `status="ambiguous"` 与候选列表请调用方指定；概念与实体类型不匹配 SHALL 拒绝。

#### Scenario: acc-mkt-read-1
- **WHEN** 以实体 code（如 stock 600000）+ 已核验概念（如 concept 12 `price.close`）+ 日期读取，以及传入未核验/已废弃/未知/同代码歧义概念
- **THEN** 未核验概念（实测 id 26）与未知 id（999999）被上游与本地闸明确拒绝且 `upstream_called=false`，已废弃概念被本地闸以 `concept_deprecated` 拒绝（线上当前 0 条已废弃，记为 gap 并用合成夹具+单测覆盖同一闸），`price.close` 同代码 3 概念返回候选而不静默换一个给结果

### Requirement: 已核验读取返回裸五字段数值行，缺口留空不估算

校验通过后 `readMarketValue` SHALL 经 `list_entities` 名录把实体 code 解析为 `entity_type + entity_id` 并调用 `read`；数值行 SHALL 为 `{date, value, unit, source_used, from_cache}`（日期即该点 as-of，不得出现独立 `as_of` 字段）；上游 `value=null` 的日期 SHALL 留在 `missing` / `missing_dates`（`value: null`）而不进入 `rows`，不得估算。

#### Scenario: 已核验读取返回裸五字段数值行与缺口留空
- **WHEN** 以实体 code（如 stock 600000）+ 已核验概念（如 concept 12 `price.close`）+ 日期读取
- **THEN** 数值行仅 `{date, value, unit, source_used, from_cache}`（2026-12-28 实测 2025-01-02 = 10.13 CNY / astock_sina_daily；无独立 `as_of` 字段）；无值日期 `value=null` 只列 `missing` / `missing_dates`、不进入 `rows`，不估算

### Requirement: 窗口序列显式 fill_gaps:false，points 按日期升序逐点照抄上游

`readMarketSeries` / `GET /api/solution/marketing/values/series` SHALL 以已核验概念（同一前置闸，拒绝不调用上游）、实体 code 与 `start/end` 窗口调用 `read_series`，且显式 `fill_gaps: false`（只用缓存内最高排位来源，不 dispatch、不插值）；`points` SHALL 按日期升序返回 `{date, value, unit, source_used}` 且每条值逐点照抄上游，缺数日绝不插入 `points`。

#### Scenario: acc-mkt-read-2
- **WHEN** 跨日期窗口取同实体同概念的序列（如 stock 600000 × concept 12，2025-01-01..2025-02-10，其中含周末与春节缺口日）
- **THEN** 序列按日期返回 `{date, value, unit, source_used}`（实测 22 点、count=22、升序）；窗口 41 天与 count 差 19 天 = `missing_dates` 19 天（含上游 `coverage.missing=[["2025-01-28","2025-02-04"]]` 展开 8 天），缺数日全部留空、不插值；未核验概念在 `read_series` 同样被本地闸拒绝且 `upstream_called=false`

### Requirement: 派生缺数与来源切换显式标注为新增字段

`gaps` SHALL 以 `derived: true` 明确标注：`window_slots / window_days`、`count_window_difference`（count 与窗口槽位/天数之差）、`missing_dates` / `missing_slots`、`upstream_missing_ranges` 与展开的 `upstream_reported_missing_dates`、`upstream_complete`、`degraded`、`note`；`source_switches` SHALL 由逐点 `source_used` 比对派生并标注 `source_switches_derived: true`、`source_switch_upstream_field: false`（上游 points 无显式切换字段）。

#### Scenario: 派生缺口与来源切换显式标注 derived
- **WHEN** 跨日期窗口取同实体同概念序列（含缺口日），或逐点 `source_used` 出现多来源切换（2026-12-28 实测单源窗口无切换，记为 gap；多来源切换用合成夹具）
- **THEN** `gaps` 标 `derived: true`、`source_switches` 标 `source_switches_derived: true` 且 `source_switch_upstream_field: false`；缺数日只列 `missing_dates` / `missing_slots`、绝不插进 `points`；多来源夹具标出 2025-01-06 `src_a→src_b`，不冒称上游已有字段

### Requirement: 上游不可用时诚实失败，不伪造数值

当 `market-public` 上游未授权、不可达或调用失败时，读取 SHALL 返回 `status="failed"` / 503 `{available:false}` 且 `rows=[]` / `points=[]`，不得返回任何估算或占位数值。

#### Scenario: 上游不可用时诚实失败
- **WHEN** `market-public` 上游未授权（401/403）、不可达或调用失败
- **THEN** 返回 `status="failed"` / 503 `{available:false}` 且 `rows=[]` / `points=[]`，不返回任何估算或占位数值（`node --test test/market-concept-read.test.mjs` 的未授权与 503 用例覆盖）