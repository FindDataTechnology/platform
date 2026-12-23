# facet-observability-metrics Specification

## Purpose
TBD - created by archiving change facet-observability-metrics. Update Purpose after archive.

## Requirements

### Requirement: Facet 提供通用 collector 注册表

`lib/facet-metrics.js` SHALL 导出 `createCollectorRegistry()` 与 `hostCollector()`，collector 声明
`{id, layer, title, description, collect}`；`collect()` SHALL 返回 `{metrics: {<id>: {value, unit, direction, label}}}`。
单个 collector 抛错 MUST 只把该 collector 标为 `status="error"` 并继续其他 collector，不得中断整次快照。

#### Scenario: 一个 collector 失败不影响其他 collector

- **WHEN** 注册 ok 与 bad 两个 collector，bad 的 collect 抛错
- **THEN** 快照包含 2 个 collector，ok 为 `status="ok"` 且指标可读，bad 为 `status="error"` 且带 error 文本

### Requirement: L0 宿主机 collector

`hostCollector({osModule, statfs, root})` SHALL 只读采集并输出至少
`host.disk_free_pct`(up)、`host.disk_used_pct`(down)、`host.mem_free_pct`(up)、`host.load1`(down)、
`host.load5`(down)、`host.load15`(down)、`host.rss_bytes`(info)、`host.uptime_sec`(info)。

#### Scenario: 注入 os/statfs 得出确定性读数

- **WHEN** totalmem=1000、freemem=250、statfs 中 avail/blocks=10/100
- **THEN** host.disk_free_pct=10、host.disk_used_pct=90、host.mem_free_pct=25

### Requirement: 日桶快照幂等存储与保留

`collectSnapshot` SHALL 以 Asia/Shanghai 日界生成 `bucket=YYYY-MM-DD` 与
`{schema:"facet-metrics/v1", bucket, takenAt, collectors}`；`upsertSnapshot(storePath, snapshot)` SHALL 按 bucket
upsert（同桶只留一行）并按 `maxSnapshots` 保留最近桶；写入 MUST 为临时文件 + rename。

#### Scenario: 同日两次快照只留一行且保留裁剪

- **WHEN** 对同一 Asia/Shanghai 日写两次快照，再写一个新桶并把 maxSnapshots 设为 2
- **THEN** 同桶后总数仍为 1；裁剪后只剩最新的 2 个桶

### Requirement: 基线对比与退化判定

`baselineOf(history, {excludeBucket, days=7, minSamples=3})` SHALL 取被判定桶之前 ≤days 天同指标中位值；
`samples < minSamples` MUST 不足以判定。`compareSnapshotToBaseline` SHALL 输出逐指标行
`{id, label, unit, direction, current, baseline, samples, deltaPct, verdict}`；`verdict ∈
{ok,better,worse,no-baseline,insufficient-samples,info}`，`alarms` 只含 `worse`。

#### Scenario: up/down 两向判定与样本不足

- **WHEN** 前 3 天 up 指标值为 10/20/30，当前值为 10
- **THEN** up 指标 baseline=20、verdict=worse；同值 down 指标 verdict=better；info 指标 verdict=info；
  无历史样本时 verdict=insufficient-samples

### Requirement: facet metrics CLI 可运行

`facet metrics <collectors|snapshot|show|history>` SHALL 可经 `facet/cli/facet.js` 调用并支持 `--json`、`--store`、
`--days`。`show` 在空 store MUST 返回 `{ok:false, code:"NO_SNAPSHOT"}` 且退出 1；有快照但历史不足时逐指标
`insufficient-samples` 且退出 0。

#### Scenario: 临时 store 的 snapshot/history/show 往返

- **WHEN** 用临时 store 跑 snapshot，再跑 history 与 show
- **THEN** snapshot 返回 ok 且 total=1，history 返回 1 项，show 返回 ok 且行中含 insufficient-samples；
  空 store 上 show 返回 NO_SNAPSHOT 且退出 1

### Requirement: 指标快照存储首版为本地 JSON（含 PG 迁移路径）

Facet 指标快照存储 v1 SHALL 使用本地 JSON（`~/.facet/metrics/snapshots.json`）作为**显式例外**，
MUST NOT 把它当作默认终态。迁移目标 SHALL 是本机共享 PostgreSQL 5432 实例，逻辑隔离用独立
schema `facet_metrics`，连接串由 `FACET_METRICS_STORE_URL`（或复用 `TIDE_PG_*`）提供；适配器
MUST 保持 `loadSnapshotStore/upsertSnapshot` 的签名不变，且 MUST NOT 为此新建独立 PostgreSQL 实例。

#### Scenario: 换存储只换适配层，调用方不变

- **WHEN** 存储从本地 JSON 切到 `FACET_METRICS_STORE_URL` 指向的 `facet_metrics` schema
- **THEN** `loadSnapshotStore/upsertSnapshot` 的签名与返回形状不变，`facet metrics snapshot/history/show` 的行为不变
