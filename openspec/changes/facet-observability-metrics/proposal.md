---
story: none
story_exempt_reason: "纯工具/测试基建：Facet 侧指标注册表/collector 运行器/日桶快照存储/基线判定；是 Tide 等组件共用的监控底座，不直接交付终端产品故事"
---

# Proposal: facet-observability-metrics — Facet 承接通用观测底座，Tide 只保留领域指标

## Why（2026-12-22 用户：「监控不应放到 tide，而应该放到 facet」「巡检前先把 facet 和 tide 的问题落地」）

- 12-21 的监控分层结论：**Facet 负责通用观测能力**（指标注册表、collector 运行器、时间序列/快照存储、基线对比与回归告警、保留策略、看板/API），**Tide 只保留领域指标与语义解释**（wave/task/session/gate/admit/findings/blueprint 等），通过薄 exporter 接入 Facet。
- 当前 Tide 自己落了 `tide-eval-baseline`（13 个指标、`tide_metric_snapshots` 表、`tide metrics show/history`）。它证明了口径固化的价值，但如果把通用采集、存储、告警、看板都继续建在 Tide，会形成第二套监控栈，其他组件（fd-memory、gateway、pg）无法复用。
- Facet 已有 CLI 宿主、数据目录约定（`FACET_HOME` → `~/.facet`）和 doctor 读面，但没有指标注册表/快照存储/基线判定。需要先落一层最小可运行的通用底座，供 Tide 等领域 exporter 挂入。

## What Changes

1. **指标注册表与 collector 运行器（`lib/facet-metrics.js`）**
   - `createCollectorRegistry()`：`register({id, layer, title, description, collect})` / `list()` / `collect({now, context})`；
   - 单个 collector 抛错只标记该 collector `status="error"`，不拖垮整次快照；
   - 内置 `hostCollector()`（L0 宿主机资源：根卷可用/使用率、内存空闲率、load1/5/15、进程 RSS、uptime；只读、无子进程）；
   - 指标统一形状 `{value, unit, direction: up|down|info, label}`，`flattenMetrics(snapshot)` 拍平供基线对比。
2. **日桶快照存储（本地 JSON，原子替换）**
   - 默认路径 `~/.facet/metrics/snapshots.json`（遵守 `FACET_HOME`；`FACET_METRICS_STORE` / `--store` 可覆盖）；
   - bucket 按 Asia/Shanghai 日界 `YYYY-MM-DD`；同日重复 snapshot 幂等 upsert；保留最近 N 个桶（默认 400，`--retention` 可调）；
   - 存储结构 `{schema:"facet-metrics-store/v1", snapshots:[...]}`，写入走临时文件 + rename。
3. **基线对比（纯函数）**
   - `baselineOf(history, {excludeBucket, days=7, minSamples=3})`：取被判定桶之前 ≤7 天同指标中位数；样本 <3 → 不足以判定；
   - `compareSnapshotToBaseline(snapshot, history, {regressionPct=30})`：逐指标输出 `{id,label,unit,direction,current,baseline,samples,deltaPct,verdict}`；up/down 两向判定 worse/better/ok/info/insufficient-samples；
   - `alarms` 只返回 `worse` 行。
4. **CLI 入口（`facet metrics`）**
   - `facet metrics collectors [--json]`
   - `facet metrics snapshot [--json] [--store <path>] [--retention N]`
   - `facet metrics history [--json] [--store <path>] [--days N]`
   - `facet metrics show [--json] [--store <path>] [--days N]`
   - 无快照时 `show` 返回 `{ok:false, code:"NO_SNAPSHOT"}` 且退出码 1，不打印全 0 正常表；
   - `facet cli` 命令表与 rawArgs 拦截接入 `metrics`，帮助可见。
5. **测试（能红能绿）**
   - `facet/cli/metrics-commands.test.mjs`：registry 失败隔离、host 采集、日桶 upsert 幂等与保留裁剪、minSamples/median/up-down 判定、CLI JSON 往返与 NO_SNAPSHOT 退出码。

## Out of Scope（后续另立或另卡）

- 不把 `tide-eval-baseline` 的 13 个领域指标搬入 Facet；Tide 只作为 collector 通过 `tide metrics show --json` 或 `tide metrics export` 接入（后续接线卡）。
- 不做 Web 看板、HTTP API 与 PG 存储迁移；当前先用本地 JSON 跑通通用底座，存储适配层留待后续（共享 PG 5432 的逻辑隔离方案另行设计）。
- 不做自动告警通知（当前只产出 `alarms` 行，由巡检/看板消费）。

## 判据（能红能绿）

- `node --test facet/cli/metrics-commands.test.mjs` 全绿；
- `node facet/cli/facet.js metrics collectors --json` 返回 host collector；
- 临时 store 上 `snapshot` 两次同桶仍 1 行，`show` 在无历史时逐指标 `insufficient-samples`，空 store `show` 退出 1。详见 `specs/facet-observability-metrics/spec.md`。
## 存储决策（任务 2.2）

- 首版存储 = 本地 JSON（`~/.facet/metrics/snapshots.json`）是**显式例外**，不是默认终态。
- 迁移路径：未来切到本机共享 PostgreSQL 5432 实例，逻辑隔离用独立 schema `facet_metrics`；连接串由 `FACET_METRICS_STORE_URL`（或复用 `TIDE_PG_*`）提供；适配器必须保持 `loadSnapshotStore/upsertSnapshot` 接口不变；不新建独立 PostgreSQL 实例。
