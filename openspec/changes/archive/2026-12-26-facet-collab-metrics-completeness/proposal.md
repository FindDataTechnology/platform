# Change: facet-collab-metrics-completeness

## Why
长期协作指标目录中仍有多项指标为纯占位或缺少真实可计算来源：`iteration_rework_rate`、`cost_per_verified_change_tokens`、`cross_tenant_leak_incidents` 仅返回 unavailable；`goal_round_verified_rate`、`human_intervention_rate` 因 `goal_rounds` 为空长期无值；`unread_age_p95_hours` 因无 `work_narrative_reads` 长期无未读样本。用户要求把剩余 6 项全部补齐到真实可计算、可验证。

## What Changes
- `iteration_rework_rate`：读取 tide `wave_reviews` 与 `task_events`/`task_ledger` 的 rework/wave_reopened/forced_redo，以首次 pass 为验证通过，此后 block/reopen 计入返工。
- `cost_per_verified_change_tokens`：新增 `collab_token_ledger` 表、HTTP/CLI 写入查询接口与真实计算；无条目显式 null。
- `cross_tenant_leak_incidents`：新增 `collab_tenant_isolation_audits` 表、事务内双租户探针审计与 HTTP/CLI 入口；无审计显式 null，有审计汇总 leaks。
- `unread_age_p95_hours`：无显式读游标的 active|blocked 叙事按默认读者 `owner@local`、lastSeq=0 作为隐式未读游标。
- 真实 Goal Loop 轮次（declare/tick/local_green/ci_green）产生 `goal_round_verified_rate` 与 `human_intervention_rate` 样本；目录 version 7，蓝图 version 10。

## Impact
- 指标目录 `docs/long-term-collaboration-metrics.yaml` v7、文档 §14、蓝图 `product-blueprints/long-term-collaboration.yaml` v10。
- 新增 `lib/collab-tenant-audit.js`、`test/collab-metrics-completeness-pg.test.mjs`；扩展 `lib/collab-metrics.js`、`lib/collab-metrics-store.js`、`facet/collab-metrics-routes.js`、`facet/cli/collab-metrics-commands.mjs` 与测试。
- metric_schema_version 保持 1；不引入 SQLite；缺失数据仍显式 null。
