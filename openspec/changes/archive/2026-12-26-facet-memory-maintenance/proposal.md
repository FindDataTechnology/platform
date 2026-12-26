---
stories: [us-collab-memory-maintenance]
---

# Change: facet-memory-maintenance

## Why

第四轮把运行时记忆沉淀成 pending 候选并记录复用回执，但记忆层仍缺少维护闭环：成功回合的复用没有计入 `success_count` / `last_verified_at`；矛盾或长期未复用的记忆不会进入可审计的过期流程；`expired` 状态仅停留在卫生评估口径中，没有真实迁移入口；看板只能看到候选与健康，看不到维护动作。

## What Changes

- 新增纯策略 `lib/memory-maintenance.js`（`memory-maintenance/1`、`memory-maintenance-run/1`）：确定性输出 `expire | review | keep`，排序与原因可解释；`mmr:<sha1[:20]>` 维护运行 ID。
- `lib/harness-layer-store.js`：`harness_memory_entries` 追加 `expired_at/expire_reason`；新增 `harness_memory_maintenance_runs` 审计表；`planMemoryMaintenance / runMemoryMaintenance / listMemoryMaintenanceRuns`；`recordMemoryUsage` 首次成功复用回执同步递增 `success_count` 并刷新 `last_verified_at`。
- `facet/harness-routes.js`：新增 `GET/POST /api/harness/memory/maintenance`、`GET /api/harness/memory/maintenance/runs` 与 `overview.memory.maintenance`。
- `facet/cli/spec-commands.mjs`：新增 `memory maintenance [--apply]`、`memory maintenance-runs`。
- `facet/web/public/observability.html`：`#harness-layer` 新增「记忆维护」pill、卡片与维护动作表。
- 蓝图 v18（第二十二条故事 `us-collab-memory-maintenance`）、能力种子新增 4 个 ready 能力、OpenSpec 归档与文档同步。

## Impact

- 默认 dry-run，显式 apply 只做状态迁移不删除行；过期记忆自动退出 active 记忆上下文包。
- 复用共享 PG 5432 `facet` 库；按 tenant/project/scope 隔离；无独立数据库。
