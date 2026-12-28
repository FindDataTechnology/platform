# investment-research-series-registry-evidence Specification

## Purpose

investment-research 蓝图 `us-inv-series-registry`（数据系列有可浏览的登记册：口径、频率、来源）的验收证据契约：以 `lib/investment-series-registry.js`（登记 / 浏览 / 过滤 / 来源停更与超期判定）、`server/routes/investment-series-registry.js`（REST `/api/investment-research/series-registry[/register]`，`server.js` 已注册）为证据对象，经 `scripts/test-investment-research-stories.mjs` 的 `us-inv-series-registry.acc-inv-reg-1` / `.acc-inv-reg-2` 两条判据在真实 loopback HTTP 上复跑：登记多个系列后浏览登记册 MUST 逐条列出名称、口径说明、更新频率与来源并支持关键词过滤；来源停更或超期未更新的系列 MUST 标注「来源停更」与最后更新时间，MUST NOT 显示成正常在架；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 浏览系列登记册列出名称、口径说明、更新频率与来源并可按关键词过滤
`us-inv-series-registry` SHALL 以 `lib/investment-series-registry.js`（`createSeriesRegistryService` 的 `register` / `browse`）与 `scripts/test-investment-research-stories.mjs` 的 `us-inv-series-registry.acc-inv-reg-1` 判据为证据对象：经真实 loopback HTTP 浏览登记册时，每个系列 MUST 带非空名称、口径说明、更新频率（含标签）、来源与最后更新时间；关键词过滤（名称/口径/来源大小写不敏感/频率/多词 AND）MUST 命中对应系列，无命中 MUST 返回空列表；过滤只读不改全量。缺任一展示字段的响应 MUST 被判据判红。

#### Scenario: 真实 loopback HTTP 登记 5 个系列后浏览返回 5/5 完整字段，关键词过滤命中准确
- **GIVEN** 数据面经 `POST /api/investment-research/series-registry/register` 登记 5 个系列（`astock:000001_close` 平安银行收盘价、`astock:000300_close` 沪深300收盘价、`macro:macro_cpi_yoy` CPI 同比、`astock-legacy:000001_ma10` 平安银行 10 日均线、`wind-old:shibor_on` 隔夜 Shibor），评估时刻固定为 2026-12-29T03:00:00.000Z
- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-series-registry --scenario acc-inv-reg-1`
- **THEN** 退出 0 并输出 `pass us-inv-series-registry.acc-inv-reg-1`：`GET /api/investment-research/series-registry` 返回 `ok=true`、`schema=investment-series-registry/1`、`total=count=5`，每条系列都带非空 `name` / `caliber_description` / `frequency` / `frequency_label` / `source` / `last_updated`；`astock:000001_close` 为「平安银行收盘价 / 沪深 A 股日线收盘价（前复权）/ daily·每日 / astock」，`macro:macro_cpi_yoy` 为「CPI 同比 / 全国居民消费价格指数同比增速 / monthly·每月 / macro」；关键词过滤 `q=平安银行收盘` 命中 1 条、`q=消费价格` 命中 1 条、`q=MACRO` 命中 1 条（大小写不敏感）、`q=每月` 命中 1 条、多词 AND `q=astock 300` 命中 `astock:000300_close`、`keyword=不存在的系列` 返回空列表且 `total` 仍为 5；结构化过滤 `source=astock` 命中 2 条、`frequency=日更` 命中 3 条；负例（去名称 / 去口径说明 / 去更新频率 / 去来源 / 计数不一致）同一判据均判红

### Requirement: 来源停更或超期未更新的系列标注「来源停更」与最后更新时间且不显示成正常在架
`us-inv-series-registry` SHALL 以 `lib/investment-series-registry.js`（`evaluateSeriesStatus` / `buildRegistryView` / `browse` 的 `status` 过滤）与 `scripts/test-investment-research-stories.mjs` 的 `us-inv-series-registry.acc-inv-reg-2` 判据为证据对象：来源显式停更或超过 `stale_after_days` 未更新的系列 MUST 标 `status=source_stopped`、`status_label=「来源停更」`、`stale=true`、`on_shelf=false` 并带 `last_updated`；`status=active` MUST NOT 含过期系列，`status=stopped` 只列过期系列；关键词过滤后 MUST 保持停更标注。把过期系列标成在架的响应 MUST 判红。

#### Scenario: 显式停更与超期未更新的系列在浏览与筛选中均标「来源停更」、不在 status=active 结果里
- **GIVEN** 已登记 5 个系列，其中 `astock-legacy:000001_ma10` 显式 `source_status=stopped`（`last_updated=2026-09-30`）、`wind-old:shibor_on` 最后更新 2026-10-01 距评估时刻 2026-12-29 超过默认 30 天上限；其余 3 条在架
- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-series-registry --scenario acc-inv-reg-2`
- **THEN** 退出 0 并输出 `pass us-inv-series-registry.acc-inv-reg-2`：登记册 `active_count=3`、`stale_count=2`，两条过期系列均 `status=source_stopped`、`status_label=「来源停更」`、`stale=true`、`on_shelf=false` 且带最后更新时间（`astock-legacy:000001_ma10` `last_updated=2026-09-30`、`stale_reason=source_stopped`；`wind-old:shibor_on` `last_updated=2026-10-01`、`stale_reason=stale_last_updated`）；`status=active` 只返回 3 条且每条 `on_shelf=true`/`status=active`、不含任何过期系列；`status=stopped` 只返回 2 条且逐条带「来源停更」与最后更新时间；`q=平安银行` 命中 2 条且停更系列仍为「来源停更」、`on_shelf=false`、`last_updated=2026-09-30`；`stale_after_days=5` 的 `custom:weekly_note` 到期后标「来源停更」、`as_of=2026-12-23` 到期前为在架；负例（过期系列改成在架 / 标签改错 / 丢最后更新时间 / 从列表消失）同一判据均判红

### Requirement: us-inv-series-registry 场景声明与蓝图双侧登记
`investment-research-series-registry-evidence` SHALL 在 `acceptance.yaml` 声明 `us-inv-series-registry` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-inv-series-registry 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs investment-research-series-registry-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-inv-series-registry.acc-inv-reg-1`、`us-inv-series-registry.acc-inv-reg-2`）valid；`product-blueprints/investment-research.yaml` 的 `us-inv-series-registry` 的 `links.changes` 含 `investment-research-series-registry-evidence`，且 `status` 仍为 draft