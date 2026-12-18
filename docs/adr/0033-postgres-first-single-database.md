# ADR-0033: 所有服务优先 Postgres，客户本地默认单库（PG 16 + pgvector）

日期: 2026-12-18
状态: 已接受（用户裁决：「我倾向于以后所有的服务尽量走postgres」「我倾向于单库」）

## 背景

facet/tide 系列服务目前持久化分裂：tide 波次台账在 `~/.facet/tide.db`（SQLite），
主业务在 `data/app.db`（SQLite），图在 FalkorDB，向量在 Qdrant。多智能体 + 多 harness
并发派卡实测已撞 SQLite 单写者限制：

- 台账 351MB / 1,234 卡 / 85,632 事件 / 19,832 波次；
- 并发 claim 连续 3 次 SQLITE_BUSY → `task.ledger_contended`（batch3 实撞）；
- 排查发现不是 harness 配额不足，而是单写者锁竞争——架构层问题，不是调参问题。

同时实测三库体量：Qdrant 2.1GB（单集合 `law_chunks_v2`）、FalkorDB 数据目录近空
（只有备份 RDB）。当前数据体量下，三库分离带来的运维成本（三套备份/升级/监控）
远大于收益。

## 裁决

1. **所有服务优先 Postgres**：新服务默认 PG；存量服务按价值/风险排期迁移。
2. **客户本地默认单库**：PG 16 + pgvector 0.7（一条 `apt install`、一套备份、一条升级命令）。
3. **图/向量不默认外挂**：本地 < 5000 万向量或 < 1 亿边时，pgvector + JSONB/递归 CTE 就够；
   FalkorDB/Qdrant 只在大规模或专用负载时按需拆出。
4. **迁移是渐进的**：不搞大爆炸。PG 优先但 SQLite 回退保留到迁移完成。

## 现状与直接后果

- `lib/tide-pg.js`（PG 连接池）、`lib/tide-db.js`（统一入口，PG 优先但保留 SQLite 回退）、
  `scripts/tide-pg-migrate.sql`（19 表结构）已落地。
- `lib/pg-sync.js` + `lib/pg-sync-worker.js` 是已接通的真同步桥：worker_threads +
  SharedArrayBuffer + Atomics.wait 把异步 `pg` 客户端桥成 better-sqlite3 风格
  `.prepare().get/all/run()` / `.transaction(fn).immediate()`，`lib/wave-ledger.js`
  检测到 `DAAS_DATABASE_URL` / `FD_OPEN_DATA_MCP_DATABASE_URL` / `PG_DATABASE_URL`
  即走 PG，无需改写 160 处同步调用。PG 的 JSONB 回填成 TEXT JSON、BIGINT 回填成
  JS number，保持与 SQLite 读取语义一致；显式 id 导入后须跑迁移 SQL 末尾的序列修复。
- 验证（本地 PG17，2026-12-18）：导入 20376 波 / 1234 卡 / 86051 事件后，
  `tide-blueprint board --json` 与 SQLite 逐故事零差异（345 条：82 verified / 91 ready /
  21 blocked / 151 draft）；`tide status --json`、`tide admit --json`、6 条代表性故事探针
  全绿；`npm run test:tide` 32/32 通过。
- canonical PG（guangzhou-xinru:30432）当前 mesh offline，生产迁移未执行。生产切换必须
  先恢复该 PG、跑迁移与数据对账，再让服务带 PG URL 重启。

## 迁移路径（按依赖顺序）

1. canonical PG 上线 → 确认版本 ≥ 15 且可装 pgvector。
2. 跑 `scripts/tide-pg-migrate.sql` 建 19 表。
3. 把 `lib/wave-ledger.js` 的同步 API 逐步切到 `tideQuery/tideExec/tideTransaction`（异步），
   或实现同步桥（如 worker + Atomics.wait）保留 API 形状——**这是真工程，不是配置开关**。
4. 双写/回读对账后再把默认切到 PG；SQLite 回退保留一期。
5. 其余服务（chat/document/memory）按同模式排期。

## 风险

- 异步化改造面大，容易出「本地绿、并发红」；判据必须在真并发下跑。
- 单库意味着向量索引与事务争同一内存；上量后需监控 HNSW 索引内存并按阈值拆 Qdrant。
