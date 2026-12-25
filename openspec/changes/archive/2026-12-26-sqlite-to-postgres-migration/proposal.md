---
stories: [us-sub-single-database-one-postgres]
---

# Proposal: sqlite-to-postgres-migration

## Stories

- us-sub-single-database-one-postgres


## Why（用户 2026-12-18 裁决）

「不只是 tide 要完成 postgres 的切换啊，之前的所有应用，用 sqlite 的都应该切换到 postgres 吧」——ADR-0033 的落地范围此前只做了 tide（wave-ledger 同步桥）。盘面实测（2026-12-18）：

| SQLite 库 | 大小 | 打开者 | 内容 |
|---|---|---|---|
| `tide.db` | 351M | wave-ledger（已切 PG） | wave/task/event/review 台账 |
| `app.db` | 896K | 36 个模块经 `db.js` | chat/document/knowledge FTS/bench/prefs |
| `fleets.db` | 356K+多份 | 15 个模块直接开 | fleets/session_budget/task 表副本 |
| `packs.db` | 256K | facet 看板 | pack 安装/部署/结算/密钥 |
| `trace.db` | — | server/trace.js | 通知轨迹 |
| `clusters.db` / `task-flows.db` / `threads.db` / `studio-docs.db` | 小 | cron/facet | 集群、任务流、线程、蓝图文档 |

问题有两层：① 客户本地部署多库 = 备份/恢复/权限管理 × N；② 多智能体多 harness 并发写 SQLite 单写者会 `SQLITE_BUSY`（tide 已实锤，其他库同构）。

## What Changes

1. **统一入口先扩面**：`db.js`（app.db 的 36 个调用方）接入 `lib/tide-db.js` 同款的 PG 优先/SQLite 回退选择——同一把 `DAAS_DATABASE_URL`。
2. **fleets.db 的 15 个直接开点**改走 `lib/wave-ledger.js::getWaveDb()`（已是 PG 同步桥）或新抽的共享 open 函数，消除第二份 task 表副本的写面。
3. **迁移 SQL**：`scripts/tide-pg-migrate.sql` 扩到 app.db / packs.db / trace.db / clusters.db / task-flows.db / threads.db / studio-docs.db 的表（JSONB/tsvector 保持语义）。
4. **数据导入器**：`scripts/sqlite-to-pg-import.mjs`——按库导出（CAST 时间戳、JSON 列）、COPY、序列修复（复用 tide 已验证的四件套）。
5. **回退纪律**：未设 PG URL → SQLite 照旧，启动日志具名声明回退；设了 → 只写 PG（不双写）。

## 判据

- A1/A2/A3（蓝图场景）：四类状态落 PG、并发零 SQLITE_BUSY、无 PG 时具名回退。
- 每库迁移对拍：迁移后行数一致 + 抽 100 行逐字段一致（`sqlite3 .dump` 与 PG SELECT 对比，不比字节）。
