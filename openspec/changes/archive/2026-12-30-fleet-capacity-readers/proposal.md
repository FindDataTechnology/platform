---
stories:
  - us-wxr-capacity-truth
---

# Change: fleet-capacity-readers

## Why

`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-capacity-truth`（容量与延迟有真实读数，缺数据不写零）status=ready，`links.changes` 指向 `fleet-capacity-readers`，但本仓没有对应的 change 与 `acceptance.yaml`，Goal Loop 将其报为 orphan-link（links.changes 指向不存在的 change），场景证据链无法闭合。

容量读面的实现已在兄弟仓 fd-wanxing（已归档 change `fleet-capacity-readers`，commit 4bcc338「feat(fleet): capacity readers over turns, rollups and API」）：fleet-observer 把回合延迟五段（queue/spawn/first_token/tools/settle）、租约与 wake 归因写入 SQLite `usage_rows` 并汇总到 `rollup_agent_hour` / `rollup_harness_hour`，`/api/fleet/v1/capacity` 输出 qps/avg_turn_ms/cold_wake_ratio/by_harness p50-p95/lease_coverage，未知字段一律 null 并列入 unknowns；`scripts/capacity-report.mjs` 以 `ceil(QPS × avg_turn_s × 1000 / sessions_per_process)` 估算进程数并输出 unknowns 清单。本 change 作为该故事在本仓的证据载体：补 `acceptance.yaml` 与可复跑真跑判据，不改兄弟仓实现，不改故事正文与 ready 状态（不手改 verified）。

## What Changes

1. `scripts/wanxing-capacity-truth-probe.mjs`：新增真跑探针，直接加载 fd-wanxing fleet-observer（真实 Express 应用 + 真实 SQLite 事件/统计账本 + 127.0.0.1 回环 HTTP）与 `scripts/capacity-report.mjs`：
   - A1：POST `/ingest` 3 条带 latency 分段（显式 0、缺段/错型）的 `turn_ended` 事件 → `rollupPass` → 读 `/api/fleet/v1/capacity` 与 `board.capacity`：`cold_wake_ratio`/`avg_turn_ms`/`cold_wakes`/`warm_wakes`/`by_harness` p50/p95/`lease_coverage` 有值；`queue_depth` 无 fleet 级来源时为 null 且列入 unknowns（不写 0）；`usage_rows` 五段延迟上报值保留、缺失/错型为 null 而非 0；核对 `rollup_agent_hour`/`rollup_harness_hour` 小时汇总；空数据集读面全 null 并逐项列入 unknowns。
   - A2：固定样本回放（5 并发会话 × 10 回合 × 10s / 100s 窗口 = 50 回合）经真实 ingest+rollup，跑 `capacity-report.mjs` 的 rollup 与 stats-db 两条读路：`processes_needed=5` 与实测并发（回合区间重叠扫描 peak/avg=5）偏差 0% ≤20%，报告输出 unknowns 清单（含 `queue_depth` 等）、JSON/Markdown 落盘非空、同一固定样本二次回放逐字段一致。
2. `scripts/test-wanxing-runtime-stories.mjs`：新增 `capacity-truth` 特性探测与 `us-wxr-capacity-truth.A1` / `A2` 两条判据；找不到可运行 fd-wanxing 实现或探针断言失败时具名报红，不 skip、不做静态锚。
3. `acceptance.yaml`：2 条 dotted 场景声明（`us-wxr-capacity-truth.A1` / `A2`）。
4. 蓝图链接已存在（`us-wxr-capacity-truth.links.changes: [fleet-capacity-readers]`），本 change 同名落地后双侧登记闭合，无需改蓝图，status 保持 ready。

## Stories

- `us-wxr-capacity-truth` — 作为运维，希望队列深度、冷启占比、延迟分解进小时汇总，容量公式用实测校准，以便扩容判断有数据依据。

## 判据口径

- A1 判「有值就是实测、没来源就是 null + unknowns」：3 条事件里 s-full 显式全段（`queue_ms=0` 保留）判 cold，s-partial 缺 tools/settle 判 warm，s-bad 错型全 null 无 wake；读面 `turns=3`/`avg_turn_ms=5333`/`cold_wake_ratio=0.5`/`cold_wakes=1`/`warm_wakes=1`/`lease_coverage={total:3,leased:1,ratio:0.3333}`，`by_harness` p50/p95 与 rollup 行一致；`queue_depth` 恒 null 且在 unknowns（该实现未接入 fleet 级队列来源，明确未知不编造 0）；空数据集读面 qps/avg/cold_wake_ratio/queue_depth/lease_coverage 全 null 并逐项列入 unknowns。
- A2 判「容量公式可被实测样本校准」：固定回放 5 会话并发 100s（每会话 10 回合×10s=50 回合），实测并发=5；报告 `qps=0.5`/`avg_turn_ms=10000`，`sessions_per_process=1` 时 `processes_needed=5`，与实测并发偏差 0% ≤20%；rollup 读路 `unknowns=[lease_coverage,queue_depth]`、stats-db 读路 unknowns 含 `queue_depth`；两次独立回放（各自独立 SQLite 数据根）结果逐字段一致。