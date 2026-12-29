# Delta for gov-politics-export-dataset-evidence

## Purpose

锁定 gov-politics 故事 `us-gov-export-dataset`（研究结论可整批导出（带出处的数据包））的两条验收场景口径与可复跑证据边界：以本仓实现 `lib/gov-research-dataset-export.js` 把一次研究引用的多条信息流条目（fd-info）与若干政体指标（fd-zhengxin-reference `regime_timeseries`，V-Dem `v2x_*` 国家×年）整批导出为带出处的数据包——逐条含出处三件套（来源 + 条目 id + 取数时间），条目数与被引用数一致；某条引用此刻不可取时标注「取数时有效，现不可达」并原样保留取数时快照，不静默剔除。以合成研究样例（显式标注 `not_a_receipt`）跑通探针，不伪造 fd-info / fd-zhengxin-reference 实时调用回执，故事保持 `draft`。

## ADDED Requirements

### Requirement: 整批导出逐条含出处且条目数与被引用数一致

`exportResearchDataset(research, options)` SHALL 把研究对象的被引用条目（`citations`）整批导出为数据包信封：每条 MUST 带完整出处三件套（`provenance.source` 来源、`provenance.item_id` 条目 id、`provenance.fetched_at` 取数时间，信息流条目不得编造条目 id、不得以发布时刻冒充取数时间）；输出 MUST 满足 `total === referenced_count === items.length` 且 `count_matches === true`。缺任一出处字段 MUST 以 `PROVENANCE_INCOMPLETE` 拒绝导出，声明被引用数与实际条数不符 MUST 以 `COUNT_MISMATCH` 拒绝导出（不导出无出处条目凑数）。`renderResearchDataset(pack, "markdown")` MUST 在随结论交付的出处清单里逐条带来源、条目 id 与取数时间。

#### Scenario: 多条信息流条目与若干政体指标整批导出（acc-gov-export-1）

- **GIVEN** 合成研究样例 `test/fixtures/gov/research-dataset.json`（`_fixture.not_a_receipt=true`）含 `research_id`、`citation_count=5` 与 5 条引用：3 条 `stream_entry`（来源 cn-gov / cninfo / news-rss）与 2 条 `regime_indicator`（来源 v-dem，`v2x_polyarchy:EXA:2023` / `v2x_liberal:EXB:2023`），每条均带 `fetched_at` 与取数时 `snapshot`
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-export-dataset --scenario acc-gov-export-1`
- **THEN** 退出 0；`exportResearchDataset(research, {now})` 返回 `referenced_count=5`、`total=5`、`items.length=5`、`count_matches=true`、`counts.stream_entries=3`、`counts.regime_indicators=2`；逐条 `provenance.source` / `item_id` / `fetched_at` 非空且与对应引用一致并带 `snapshot`；markdown 出处清单逐条含该条条目 id、「来源 <source>」与「取数时间：<fetched_at>」

### Requirement: 不可取引用标注「取数时有效，现不可达」并保留快照不静默剔除

导出时由注入的 `checkReference` 判定每条引用此刻是否可取；当某条引用此刻已不可取（`checkReference` 返回 `false`、`{reachable:false, reason}` 或抛错）时，导出结果 MUST 保留该条（不得静默剔除），MUST 将其 `source_status.reachable` 置为 `false`、`label` 含「取数时有效，现不可达」（可附原因），并 MUST 原样保留取数时快照（`snapshot` 与输入深度相等、`snapshot_retained=true`）；其余可取条目 MUST 仍标为可取。`renderResearchDataset(pack, "markdown")` MUST 同样保留该条并输出「取数时有效，现不可达」标注。

#### Scenario: 某条引用此刻已不可取（acc-gov-export-2）

- **GIVEN** 同一合成研究样例 5 条引用中的第 2 条 `cninfo:2026-12-04:doc-0002` 带取数时 `snapshot`；测试注入 `checkReference` 对该 `item_id` 返回 `{reachable:false, reason:"上游条目已下线"}`、对其余引用返回 `true`
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-export-dataset --scenario acc-gov-export-2`
- **THEN** 退出 0；数据包仍为 5/5 条（`items.length === referenced_count === 5`），`unreachable_count=1`；该条 `source_status.reachable=false` 且 `label` 含「取数时有效，现不可达」，`snapshot` 与原引用快照逐字段相等且 `snapshot_retained=true`；其余 4 条 `source_status.reachable=true`；markdown 清单仍含该条条目 id 并标注「取数时有效，现不可达」

### Requirement: 故事场景判据以可复跑探针为证据，合成样例不构成实时回执

`us-gov-export-dataset` 的两条场景判据 SHALL 由 `node scripts/test-gov-politics-stories.mjs --story us-gov-export-dataset --scenario acc-gov-export-1|acc-gov-export-2` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；`GOV_STORIES_RESEARCH_FILE` 指向变异副本时判据 MUST 具名报红。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-export-dataset-evidence` 并检视 `product-blueprints/gov-politics.yaml`
- **THEN** 2 条场景声明 valid；`us-gov-export-dataset` 的 `links.changes` 含 `gov-politics-export-dataset-evidence`；样例 `_fixture.not_a_receipt=true` 且故事状态仍为 `draft`（不把合成样例当实时回执标 verified）