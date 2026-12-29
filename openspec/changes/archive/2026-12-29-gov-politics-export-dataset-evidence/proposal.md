---
lane: fix
stories:
  - us-gov-export-dataset
---

# Change: gov-politics-export-dataset-evidence

## Why

`us-gov-export-dataset`（研究结论可整批导出（带出处的数据包））的实现已于 2026-12-29 落地本仓（sprint-20261229-092128 pkt-014，commit `225e3b6b1a`）：

- `lib/gov-research-dataset-export.js`：`exportResearchDataset` 把一次研究引用的信息流条目（fd-info）与政体指标（fd-zhengxin-reference `regime_timeseries`，V-Dem `v2x_*` 国家×年）整批导出为带出处的数据包——逐条含出处三件套（`source` 来源 + `item_id` 条目 id + `fetched_at` 取数时间），条目数与被引用数一致（`total === referenced_count === citations.length`，声明被引用数与实际不符抛 `COUNT_MISMATCH`，缺出处抛 `PROVENANCE_INCOMPLETE` 拒绝导出无出处条目）；某条引用此刻不可取（`checkReference` 返回 false / `{reachable:false,reason}` / 抛错）时标注「取数时有效，现不可达」并原样保留取数时快照，不静默剔除；`renderResearchDataset` 支持 json 与 markdown 出处清单。
- 测试与探针：`lib/gov-research-dataset-export.test.mjs`（13 条单测）、`test/fixtures/gov/research-dataset.json`（5 条引用：3 条信息流条目 + 2 条政体指标）、`scripts/test-gov-politics-stories.mjs` 的 `us-gov-export-dataset.acc-gov-export-1|2` 两条场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核验现有行为、补显式合成样例标记、把已可复跑的探针登记为 story-evidence 载体并完成双侧登记，不改已经生效的导出行为，也不把故事状态手改为 verified。

## Stories

- `us-gov-export-dataset` — 研究结论可整批导出（带出处的数据包）（r-gov-analyst）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 把蓝图 `acc-gov-export-1` / `acc-gov-export-2` 绑定到可复跑探针 `node scripts/test-gov-politics-stories.mjs --story us-gov-export-dataset --scenario acc-gov-export-1|2`。
2. 新增 `specs/gov-politics-export-dataset-evidence/spec.md` 规格增量，锁住整批导出逐条出处三件套、条目数与被引用数一致、不可达引用标注「取数时有效，现不可达」并保留快照不静默剔除，以及合成样例不构成实时回执的证据边界。
3. `product-blueprints/gov-politics.yaml`：为 `us-gov-export-dataset` 登记 `links.changes: [gov-politics-export-dataset-evidence]`（附实现指针注释），蓝图 version 12→13 并追加 history v13（故事正文、验收场景文本与 `status: draft` 保持不变）。
4. `test/fixtures/gov/research-dataset.json`：在保留既有 `note` 的同时补 `_fixture` 块（`kind=synthetic-contract-shape`、`not_a_receipt=true` 与建模依据），显式声明为合成样例、非 fd-info / fd-zhengxin-reference 实时调用回执。

## 判据口径

- `acc-gov-export-1`：研究样例含 5 条引用（3 条 `stream_entry` 来自 cn-gov/cninfo/news-rss + 2 条 `regime_indicator` 来自 v-dem，均带 `fetched_at` 与取数时 `snapshot`、`citation_count=5`），整批导出后 `referenced_count=5`、`total=5`、`items.length=5`、`count_matches=true`，逐条出处三件套与引用一致且非空，`counts.stream_entries=3` / `counts.regime_indicators=2`，markdown 出处清单逐条含条目 id / 来源 / 取数时间。
- `acc-gov-export-2`：注入 `checkReference` 令第 2 条引用此刻不可达后仍导出 5/5 条（不静默剔除），`unreachable_count=1`，该条 `source_status.reachable=false`、`label` 含「取数时有效，现不可达」、`snapshot` 与原引用深度相等且 `snapshot_retained=true`，其余条目仍为可取；markdown 清单保留该条并标注「取数时有效，现不可达」。
- 另有 `node --test lib/gov-research-dataset-export.test.mjs` 13/13 通过（含缺出处/缺快照拒绝、计数不符拒绝、`checkReference` 抛错不丢条、快照输入隔离等边界）。

## Non-goals

- 不改 `lib/gov-research-dataset-export.js` 的运行时行为，不重写导出实现；
- 不改 `product-blueprints/gov-politics.yaml` 的故事正文、acceptance 文本与 `status: draft`（verified 由 Tide gate/verdict 按场景证据判定）；
- 不改其他 gov-politics 故事判据与既有 change；
- 不联网、不接触生产凭据，不伪造带日期的 fd-info / fd-zhengxin-reference 实时回执。

## Impact

- 文档/规格：`openspec/changes/gov-politics-export-dataset-evidence/*`、`product-blueprints/gov-politics.yaml`。
- 测例数据：`test/fixtures/gov/research-dataset.json`（仅补 `_fixture` 合成样例标记）。
- 测试：复用既有可复跑探针 `scripts/test-gov-politics-stories.mjs`（`us-gov-export-dataset.acc-gov-export-1|2`）与既有单测 `lib/gov-research-dataset-export.test.mjs`。