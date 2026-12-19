# 台账后端：Postgres 接线完成；N+1 修复后 PG 与 SQLite 同速（2026-12-19 实测）

**结论：PG 已接通、数据已迁移；第一轮「PG 慢 4.7×」的根因不是同步桥，而是 N+1
（21,415 次 SQL 里 21,404 次是同一句 `SELECT * FROM task_ledger WHERE wave_id = ?`）。
2026-12-19 修复（`listTaskLedgerByChange` 索引读）后同参数 A/B：PG 36.6s / 38.2s，
SQLite 39.8s / 37.9s —— PG ≤ SQLite×1.3 达标。**

## 第一轮 A/B 与它的误判（已被推翻）

用户 2026-12-19 裁决「系统用 sqlite 的以后要用 postgres」。接线与迁移完成后的第一轮 A/B：

| 后端 | 墙钟 | CPU |
|---|---|---|
| SQLite (`~/.facet/tide.db`) | 211.2 s | 67.6 s |
| Postgres (`tide` @127.0.0.1:5432) | 388.2 s | 103.7 s |

当时归因为同步桥 `lib/pg-sync.js` 慢（「要把桥改成批量协议」）。**这是错的。**
在 `syncCall` 里插计数器实测一轮 PG `tide drive`：**21,415 次 SQL 调用，其中 21,404 次
是同一句**：

```sql
SELECT * FROM task_ledger WHERE wave_id = ? ORDER BY priority DESC, created_at, task_id
```

而 `wave_ledger` 表正好 21,951 行——这是**全表扫波次的 N+1**，不是桥慢。桥的总耗时
只占整轮 3–4%（1000ms 卡顿另有一个 Atomics TOCTOU，已在 `b0a970ba2` 修掉）。

N+1 的位置：`scripts/tide.mjs` 的 `findChangeWave` / `collectAcrossWaves` 都先
`listWaves()` 拿全部波次、再逐波 `listTaskLedger(waveId)`。`tide admit --change <id>`
（以及 `tide inspect` 按 change 逐个拉起 admit 的路径）每判一个 change 就要扫全表。

## 修复（2026-12-19）

- `lib/wave-ledger.js`：新增 `listTaskLedgerByChange(changeId)` ——
  `SELECT * FROM task_ledger WHERE change_id = ? ORDER BY created_at DESC, task_id`，
  走既有索引 `idx_task_ledger_change`（SQLite 与 PG 两侧都有；PG `EXPLAIN` 实测
  `Bitmap Index Scan on idx_task_ledger_change`）。
- `scripts/tide.mjs`：`findChangeWave` / `collectAcrossWaves` 在 ledger 提供
  `listTaskLedgerByChange` 时改走它（无则回退原逐波循环，旧 ledger 对象兼容）。
  `collectAcrossWaves` 的「新→旧，先见即最新」前提由 `created_at DESC` 保持；
  `findChangeWave` 仍返回该波次的完整任务表（`listTaskLedger(waveId)` 一次）。
- `test/tide-admit.test.mjs`：新增 3 条用例（spy ledger 断言不再调用 `listWaves`；
  `listTaskLedgerByChange` 的排序与 change 隔离；无新函数的旧 ledger 回退路）。

计数复核（PG，`tide admit --change fix-ci-ci-20261218`）：**21,952 → 8 次 SQL**；
`SELECT * FROM task_ledger WHERE change_id = ? ...` 只打 1 次。

## 修复后 A/B（同参数，交替两轮）

命令：`TIDE_PULL_MODE=1 TIDE_INSPECT_MIN_INTERVAL_MS=999999999 PLATFORM_DATA_DIR=$HOME/.facet/data node scripts/tide.mjs drive --limit 20`
（PG 侧另加 `TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_DATABASE=tide TIDE_PG_USER=chengsishi`）

| 轮次 | SQLite | PG | 倍数 |
|---|---|---|---|
| round 1 | 39.83 s | 36.63 s | 0.92× |
| round 2 | 37.89 s | 38.19 s | 1.01× |

对比修复前基线（SQLite 211.2s / PG 388.2s）：两边都快了 5–10 倍；
**PG ≤ SQLite×1.3 达标**。回归：`test/tide-admit.test.mjs` 17/17、
`scripts/test-tide-inspect.mjs` 7/7、`lib/wave-ledger.test.js` 32/32、
`scripts/test-pg-sync-wakeup.mjs` 3/3。

## 已经接通的（可用）

- `lib/wave-ledger.js::pgUrl()`：支持 `TIDE_PG_*`（优先）与离散 `PG_HOST/PORT/USER/PASSWORD/DATABASE`
  拼 URL。此前只认 `DAAS_DATABASE_URL` 等 URL 变量，而根 `.env` 只有离散变量
  ⇒ 永远返回 null ⇒ 泵静默走 SQLite。tide 用独立库名，绝不落到 `PG_DATABASE=fd_open_data`
  的数据源仓库。
- `configureWaveLedgerDb()`：PG 可用时忽略显式 `.db` 路径。此前 `tide.mjs` 启动处
  无条件钉死 `~/.facet/tide.db`，导致 **双写**（PG 与 SQLite 同时增长）。
- `scripts/tide-pg-migrate.sql`：19 张表，幂等（连跑两次无错）。
  `session_budget*` 的 `session_id` 是 TEXT——源数据实测 130 字符，`VARCHAR(128)` 会 22001。
- `scripts/sqlite-to-pg-import.mjs`：19 张表全部落库，**15/19 逐表行数完全一致**；
  4 张差异均为外键孤儿（源数据本就有，SQLite 未开 `foreign_keys` 时写入）或导入后新增。
  孤儿具名写 `/tmp/pg-import-orphans-*.json`。

## 把 PG 设为默认前还剩的事

1. **重导数据**：PG 是 16:xx 的导入快照，落后于 SQLite 实时台账。切默认前需停泵再导一次
   （`scripts/sqlite-to-pg-import.mjs`），否则丢失导入之后的事件。
2. **改 launchd plist**：把 `TIDE_PG_HOST/PORT/DATABASE/USER` 写进
   `~/Library/LaunchAgents/cloud.finddata.tide-dispatch.plist` 并重启泵；首拍日志
   `tide launcher: backend=pg` 自证。
3. **判据**：`psql -d tide -tAc 'SELECT count(*) FROM task_events'` 持续增长，同时
   `sqlite3 ~/.facet/tide.db 'SELECT MAX(at) FROM task_events'` 与文件 mtime **冻结**；
   所有 lane worktree 的 runner 已同步到含 `pgUrl()`/`configureWaveLedgerDb()` 的代码，
   否则旧进程仍会写 SQLite（实测 `lsof ~/.facet/tide.db` 曾看到 20+ 个旧 worktree 进程）。
## 2026-12-19 傍晚补记：直连 SQLite 读写面已迁到 PG 优先（分支 `drive/pg-sqlite-readwrite`）

上面「把 PG 设为默认前还剩的事」之外，还有一层：`scripts/tide-drive.mjs`、`tide.mjs`、`tide-inspect.mjs`、
`tide-run-backlog.mjs`、`tide-archive-sweep.mjs`、`tide-slot-worker.mjs`、`tide-role.mjs`、`tide-ci-reader.mjs` 等
20 个脚本绕过 wave-ledger 直连 `~/.facet/tide.db`（better-sqlite3 与 `sqlite3` CLI 两种），翻默认后这些入口会继续读冻结的
SQLite。本次已加 `lib/tide-pg-url.js` + `lib/tide-sync-db.js`（`isPgBackend()` / `pgSyncDb()` / `pgSql()` 方言改写 /
`syncSqlExec()`），全部脚本在 `TIDE_PG_*` 存在时走 PG、否则原样走 SQLite；SQLite 路径既有 18 套测试全过，
PG 写入路径在 `tide_wt_probe`（真库 pg_dump 克隆）逐条验证过（inspect --apply、pool-sync、findings consume、
prioritize、deadline、ci-reader、role、schedule.shadow/blueprint 去重写入、archive findings capture、wave-sweep --apply）。
细节与翻默认 runbook：`openspec/changes/sqlite-to-postgres-migration/notes/2026-12-19-direct-sqlite-readwrite-pg.md`。

翻默认时别漏：**`~/Library/LaunchAgents/cloud.finddata.tide-ci-reader.plist` 也要加 `TIDE_PG_*`**（独立 launchd 任务，
不继承 dispatch 环境）；`~/.facet/dispatch/` 里仍有 `archived-recover.sh`、`land-sweep.sh`、`tide-board-sync.sh`
直接 `sqlite3 ~/.facet/tide.db`（机器本地、不在 git，需 psql 化或接受退化）。
