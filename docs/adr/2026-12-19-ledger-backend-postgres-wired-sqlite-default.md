# 台账后端：Postgres 接线完成，热路径仍用 SQLite（2026-12-19 实测结论）

**结论：PG 已接通、数据已迁移，但泵的默认后端仍是 SQLite。PG 是 opt-in。**

## 为什么不是「已迁移完成」

用户 2026-12-19 裁决「系统用 sqlite 的以后要用 postgres」。接线与数据迁移做了，
但同参数整轮 `tide drive` 的 A/B 实测显示 PG **慢 4.7 倍**：

| 后端 | 墙钟 | CPU |
|---|---|---|
| SQLite (`~/.facet/tide.db`) | **130.2 s** | 52.8 s |
| Postgres (`tide` @127.0.0.1:5432) | **607.2 s** | 93.0 s |

根因不在 PG 本身，在同步桥 `lib/pg-sync.js`：它用 worker + `Atomics` 把每条
异步 pg 查询伪装成 better-sqlite3 的同步调用，每次都要走一次
「JSON.stringify → SAB → worker 解析 → 查询 → JSON.stringify 回 → SAB」的往返。
稳态实测 **6.6-20 ms/查询**，而 SQLite 约 **0.009 ms**；一轮 drive 要跑约 676 次
查询。把已知慢 4.7 倍的实现设成泵的默认路径 = 用回归换迁移。

所以：**默认 SQLite；要试 PG 需显式**
`TIDE_PG_HOST=127.0.0.1 TIDE_PG_DATABASE=tide TIDE_PG_USER=<user>`。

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

## 要接热路径，下一步必须做的

把同步桥改成**批量协议**：一次往返送 N 条 SQL（或一段事务脚本），在 worker 里顺序执行
后一次性回。按 676 次查询/轮估算，批量到 ~50 条/往返可把桥开销从 ~13 s 压到 <1 s，
那时才有资格谈「默认切 PG」。

判据（改完后必须重跑同一 A/B）：
- 同参数整轮 `tide drive` 的 PG 墙钟 ≤ SQLite 的 1.3 倍；
- `psql -d tide -tAc 'SELECT count(*) FROM task_events'` 持续增长，同时
  `sqlite3 ~/.facet/tide.db 'SELECT MAX(at) FROM task_events'` 与文件 mtime **冻结**；
- 所有 lane worktree 的 runner 已同步到含 `pgUrl()`/`configureWaveLedgerDb()` 的代码，
  否则旧进程仍会写 SQLite（实测 `lsof ~/.facet/tide.db` 曾看到 20+ 个旧 worktree 进程）。
