---
lane: deep
stories:
  - us-bench-obs-facet-consumer
---

# Change: facet-bench-observation-consumer

## Why

知验台（`zhiyantai-internal`）已成为统一观测基础设施的归属：观测事实、指标/检查定义、append-only 快照、判定桥接与采集健康归它；FACET/Tide 只应做**生产者映射 + 薄消费面**。

但 FACET/Tide 当前仍有四套指标与多个快照落点：`facet-metric-ontology/v1`（62 条）、`tide-eval/v2`（日/批字段，`tide_eval_v2_snapshots` 按 bucket 覆盖历史）、`tide-retro`、`collab-metric-catalog/v1`（35 条，`facet.collab_metric_snapshots` 无定时采集、混存 catalog v4–v7）、`solution-ops/v1`（5 域请求时现算）；同时 `tide_metric_snapshots` 旧口径已停更。没有统一契约时，看板/日报/Agent 各自解释口径，无法对拍与迁移。

**本 change 只做 P0：产品蓝图 + FACET 消费/映射契约 + 现有目录到 canonical 定义的映射与双跑计划，不改任何业务写路径、不建表、不采集、不切读面。** 运行时由知验台 `add-bench-observation` 的 P1–P3 后续 change 承载，FACET 侧在 P1 起再按本映射接薄客户端与双跑。

## Stories

- `us-bench-obs-facet-consumer` — FACET/Tide 以薄消费面接入统一观测，双跑对拍通过后切换读面，不保留第二套公式（本仓 `product-blueprints/bench-observation.yaml`）。

## What Changes

- 新增 `product-blueprints/bench-observation.yaml`（version 1）：登记 4 条知验台侧 story（`us-bench-obs-unified-fact-snapshot`、`us-bench-obs-ontology-metric-defs`、`us-bench-obs-verdict-ledger-bridge`、`us-bench-obs-health-replay`，`links.repos: [zhiyantai-internal]`、`links.changes: [add-bench-observation]`）与本仓消费 story `us-bench-obs-facet-consumer`（`links.changes: [facet-bench-observation-consumer]`）。全部 `status: draft`，P0 不标 ready/verified。
- 新增 `docs/bench-observation-facet-map.yaml`：FACET/Tide 源表 → `obs.fact/v1` schema / collector / tier 的映射、四套现有目录到 canonical ID 的迁移映射、双跑对拍与读面开关计划、缺口/空表清单。
- 新增本 change 的 `design.md`（消费边界/薄客户端/映射与双跑/不重复造内核）与 `specs/facet-bench-observation-consumer/spec.md`（消费侧行为契约，P0 只落契约）。
- 不改 `server/*`、`lib/*`、`scripts/*` 的业务写路径与计算逻辑；不新增 FACET 指标实现；不修改现有快照写入任务与读面开关默认值；知验台契约/目录清账以 `zhiyantai-internal:docs/bench-observation-contract.md`、`docs/bench-observation-catalog-map.yaml` 为准。

## Non-goals

- 不在 FACET 侧再实现指标定义/快照/判定内核；`facet-metric-ontology.js`、`tide-eval-v2.js` 等 P0 不改，P1 切换前仍按旧路径运行。
- 不新建 FACET 看板页面；P1 以后由 FACET pack 消费统一读面（沿 `facet-domain-dashboard-pack-owned-ops-upstream`）。
- 不把 Agent 对话/工具 span 作为观测事实上传；评测/审计证据只存引用与 digest。
- 不迁移历史已覆盖丢失的快照版本（`tide_eval_v2_snapshots` 的旧 bucket 修订不可恢复，在迁移记录中标注）。
- 不在 cheap 集群内保存备份/冷归档。

## Impact

- 文档：`product-blueprints/bench-observation.yaml`、`docs/bench-observation-facet-map.yaml`、`openspec/changes/facet-bench-observation-consumer/*`。
- 跨仓：依赖 `zhiyantai-internal` 的 `openspec/changes/add-bench-observation`（P0 契约/映射）与后续 `bench-observation-runtime`（P1 读面/采集）、`bench-observation-expand`（P2 collab/solution-ops/platform 接入）。
- 验收：P0 以蓝图/change 校验、跨仓 story 关系校验与映射 YAML 解析为准；不改运行时代码与线上行为。