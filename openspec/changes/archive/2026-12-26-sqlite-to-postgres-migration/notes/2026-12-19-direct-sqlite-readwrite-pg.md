# 直连 SQLite 读写面迁到 PG（PG 优先，SQLite 仍为默认，2026-12-19）

分支 `drive/pg-sqlite-readwrite`（worktree `paas-tide-drive-pg-sqlite-readwrite-wt`，基于 `8649d0e85`）。
目标：把 tide 里绕过 wave-ledger、**直连 `~/.facet/tide.db`**（better-sqlite3 与 `sqlite3` CLI 两种）的读写入口
全部改成「PG 环境变量（`TIDE_PG_*`）存在就走 PG，否则原样走 SQLite」，为「翻默认」清掉最后一层。

## 改动面

### 新模块

| 文件 | 作用 |
|---|---|
| `lib/tide-pg-url.js` | `pgUrl()`（从 wave-ledger 抽出，零依赖）+ `isPgBackend(env)`。优先级：`DAAS_DATABASE_URL` / `FD_OPEN_DATA_MCP_DATABASE_URL` / `PG_DATABASE_URL` / `TIDE_PG_URL` → 离散 `TIDE_PG_HOST/PORT/DATABASE/USER` → 离散 `PG_*`。**`TIDE_PG_*` 优先于 `PG_*`**（根 `.env` 的 `PG_DATABASE=fd_open_data` 是数据源仓库，不是台账库）。 |
| `lib/tide-sync-db.js` | 直连入口共用辅助层（不依赖 better-sqlite3 / wave-ledger）：`pgSyncDb()` 经 `lib/pg-sync.js` 的 `PgSyncDatabase` 返回同步句柄（worker 单例，与 `getWaveDb()` 共用连接）；`pgSql(text)` 方言改写；`rowToLine(row)`（NULL→""、对象→JSON、`|` 连接，与 sqlite3 CLI 输出同形）；`splitSqlStatements(text)`；`syncSqlRows/syncSqlLines/syncSqlExec`。 |
| `lib/tide-sync-db.test.mjs` | 8 条纯函数单测（方言改写、hex 括号解析、语句拆分、rowToLine）。 |
| `lib/wave-ledger.js` | 改为 re-export `tide-pg-url.js` 的 `pgUrl/isPgBackend`；两处 SQLite 专属 SQL：`findChangeClaim` 的 `json_extract(change_ids,'$') LIKE ?` → `CAST(change_ids AS TEXT) LIKE ?`；`ensureBudgetRowOn` 的 `INSERT OR IGNORE` → `INSERT INTO ... ON CONFLICT(session_id) DO NOTHING`。 |

### 已改脚本（`isPgBackend()` 为真才走 PG，SQLite 路径保持逐字等价）

`scripts/tide-drive.mjs`、`scripts/tide.mjs`、`scripts/tide-inspect.mjs`、`scripts/tide-run-backlog.mjs`、
`scripts/tide-archive-sweep.mjs`、`scripts/tide-slot-worker.mjs`、`scripts/tide-digest.mjs`、`scripts/tide-blueprint.mjs`、
`scripts/tide-role.mjs`、`scripts/tide-wave-sweep.mjs`、`scripts/tide-rework.mjs`、`scripts/tide-ci-reader.mjs`、
`scripts/tide-proposer-sweep.mjs`、`scripts/tide-rescue-missing-deliveries.mjs`、`scripts/tide-rescue-lane-files.mjs`、
`scripts/probe-ci-wait-panorama.mjs`、`scripts/tide-pool-shadow-compare.mjs`、`scripts/tide-slot-runner.mjs`、
`scripts/lib/blueprint-gap-scan.mjs`。

要点：
- `tide-drive.mjs` 原 `INSERT OR REPLACE INTO task_queue` → 跨方言 `INSERT ... ON CONFLICT(task_id) DO UPDATE SET ... = excluded.*`；
  `sqlExec()` 走 `syncSqlExec`（多语句 `db.transaction`）；`buildScheduleShadowInsert({ pg })` 与
  `buildSuggestionEventInsert({ pg })` 的 PG 变体用 `IS DISTINCT FROM '...'::jsonb`（去重）。
- `tide.mjs`：`admit` 的 have-count、`prioritize` 的 SELECT/UPDATE、`change` 审批审计 INSERT 走 PG。
- `tide-inspect.mjs`：`--apply` 的 6 类写语句走 `sqlExec`；staleEvidence 回填 PG 用
  `jsonb_set(jsonb_set(evidence_ref,'{missing}',...),'{checks}',...)` + `(evidence_ref ->> 'missing') IS NULL`。
- `tide-run-backlog.mjs`：`_deadlineDb()` 在 PG 时返回 `pgSyncDb()`；`json_extract(e.detail,'$.to')` → PG `(e.detail->>'to')`。
- `tide-role.mjs`：`latestRoleSession` 的 `rowid DESC` → `session_id DESC`；`recordRoleSession` 的 upsert
  `turns = turns + 1` → `turns = role_sessions.turns + 1`（PG 里 `turns` 与 `excluded.turns` 同名会报 ambiguous）。
- `tide-archive-sweep.mjs` / `tide-slot-worker.mjs` / `tide-rescue-*.mjs`：`char(9)`/`hex()` 经 `pgSql()` 改写。
- `tide-ci-reader.mjs`：`judgeableTaskIds` 的 `json_extract(e.detail,'$.missing')` → PG `(e.detail ->> 'missing')`。
- 所有 `existsSync(tide.db)` 前置门都在 PG 时跳过（PG 没有这个文件）。

## PG 方言实测（tide_probe / tide_wt_probe 真 PG 验证）

| SQLite 写法 | PG 结果 | 处理 |
|---|---|---|
| `COALESCE(int_col,'')` | `invalid input syntax for type integer: ""` | `CAST(x AS TEXT)`（两边通用） |
| `text \|\| jsonb` | 解析为 `jsonb \|\| jsonb` 失败 | `CAST(detail AS TEXT)` |
| `IS NOT '...'` | 右操作数只许 NULL/TRUE/FALSE | `IS DISTINCT FROM '...'::jsonb`（jsonb 等值结构化比较；直接比 text 永远不等，因为 pg jsonb::text 规范化带空格） |
| `json_extract(x, '$.k')` | 无此函数 | `(x ->> 'k')`；`'$'` → `CAST(x AS TEXT)` |
| `json_set(x, '$.k', json('...'))` | 无此函数 | `jsonb_set(x, '{k}', '...'::jsonb)` |
| `hex(x)` / `char(9)` | 无此函数 | `upper(encode(convert_to(CAST(x AS TEXT),'UTF8'),'hex'))` / `chr(9)` |
| `INSERT OR IGNORE` / `INSERT OR REPLACE` | 语法错 | `ON CONFLICT(...) DO NOTHING` / `DO UPDATE SET ... excluded.*` |
| `rowid` | 无此列 | 用主键排序 |
| ON CONFLICT upsert 里 `col = col + 1` | ambiguous column reference | 目标表限定：`tbl.col + 1`（SQLite 同样接受） |
| `sqlite_master` 存在性检查 | 有兼容视图（`tide-pg-migrate.sql` 末尾 `CREATE OR REPLACE VIEW sqlite_master`） | 无需改 |

## 验证

SQLite（默认路径）既有测试全过：wave-ledger 32、schedule-shadow-wire 13、blueprint-gap-scan 42、findings 三套 7/13/28、
tide-drive 47、tide-inspect 7、tide-rework 3、proposer-sweep 60、blueprint-trace 3、ci-reader 1+29、wave-sweep 6、
tide-role 28、slot-runner 36、pool-shadow-compare 22、`tide.test.mjs` 32、新 tide-sync-db 8。

PG 写入验证（`tide_wt_probe` = 由真 `tide` 库 pg_dump 克隆的 173MB 副本，不动真库）：

| 路径 | 结果 |
|---|---|
| `tide-inspect --apply` | healed=4（4 条 `task.stale_merge_unblocked` 写入，4 张 staleMerge 变 ready） |
| `tide drive --pool-sync`（读+写） | 跑通；旧 queued 行被 drain 成 done；另用 `syncSqlExec` 直测 INSERT + ON CONFLICT DO UPDATE（JSONB `card_ids`）通过 |
| `tide findings consume <fp>` ×2 | 首次 consumed，第二次「已被消费过（幂等）」 |
| `tide prioritize <tid> --level 7` | task_ledger.priority=7 + 1 条 `task.prioritized` 事件 |
| `tide-run-backlog`: `deadlineSamplesOf` / `deadlineFeedbackOf` | 28 samples / `{timeouts:0,smooth:7}` |
| `tide-ci-reader.judgeableTaskIds(pgSyncDb())` | 49 个 |
| `tide-role`: recordRoleSession ×2 + bumpRoleTurns + latestRoleSession | turns=6、change_id 保留（修复 `turns` 歧义后） |
| `buildScheduleShadowInsert({pg:true})` ×2 同 detail | 落 1 行（去重有效） |
| `buildSuggestionEventInsert({pg:true})` ×2 | 落 1 行 |
| `tide-drive.realSqlRows / realSqlWrite` | `[{n:1424}]` / 插入 1 行 |
| `tide-archive-sweep.captureFindingsBeforeArchive`（sql=syncSqlLines） | written 20 findings，第二次 skipped（幂等） |
| `tide-wave-sweep --apply` | 11 zombie wave 关闭，11 条 `wave.auto_closed_stale` |
| `tide-wave-sweep`（dry-run）/ digest / blueprint trace / archive-sweep report | 正常 |

## 翻默认 runbook（**先向用户汇报，确认后才停泵**；预计停泵 1–2 分钟）

前置：本分支合入 main（`tide-launch.sh` / 各脚本取自 main 树 `/Users/chengsishi/finddata/paas-tide`）。

1. 停泵：`launchctl bootout gui/$(id -u)/cloud.finddata.tide-dispatch` + `cloud.finddata.tide-ci-reader`；确认无 slot-worker / run-backlog 残留。
2. 重导：`node scripts/sqlite-to-pg-import.mjs`（或 `/tmp/pg-import-rest.mjs`，node:sqlite 加速版）把停泵瞬间的 SQLite 全量重导进 `tide`（`task_events` 87983+ 行）。校验各表行数。
3. 改 plist（备份在 `/tmp/tide-dispatch.plist.pre-pg.bak`、`/tmp/tide-wrapper.pre-pg.bak`、`/tmp/tide.db.pre-pg-20261219-2058.bak`）：
   - `cloud.finddata.tide-dispatch.plist` 的 EnvironmentVariables 加 `TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_DATABASE=tide TIDE_PG_USER=chengsishi`；
   - **`cloud.finddata.tide-ci-reader.plist` 同样要加**（独立 launchd 任务，不继承 dispatch 环境；否则 ci-reader 读冻结 SQLite 并写 SQLite `task.ci_red`）。
4. 重启两枚 plist（bootstrap），看首拍日志 `tide launcher: backend=...`。
5. 验证判据：`psql -d tide -tAc 'SELECT count(*) FROM task_events'` 持续增长；`sqlite3 ~/.facet/tide.db 'SELECT MAX(at) FROM task_events'` 与文件 mtime 冻结；`lsof ~/.facet/tide.db` 无 runner/launcher 进程；`tide inspect --json` 的 backend=postgres。

### 翻默认时仍在直连 SQLite 的机器本地面（~/.facet/dispatch，不在 git 里，需一并处理或接受退化）

| 脚本 | 何时跑 | 读/写 SQLite 的 SQL | 冻结后影响 |
|---|---|---|---|
| `~/.facet/dispatch/archived-recover.sh` | launcher 每拍（tide-launch.sh:70） | `SELECT status` / `UPDATE task_ledger SET status='ready'` | 停止生效（读到冻结状态；UPDATE 落到废弃库） |
| `~/.facet/dispatch/land-sweep.sh` | `maint_run landscape` 300s | `SELECT task_id FROM task_ledger WHERE status='ready' AND kind IN ('implement','review','verify')` | 停止触发落地扫描 |
| `~/.facet/dispatch/tide-board-sync.sh` | `maint_run boardsync` 1200s | `sqlite3 .backup` 后 scp 到集群 dashboard `/opt/platform/facet/tide.db` | dashboard 快照停更（需改从 PG 导出或接受停更） |
| `scripts/tide-launch.sh:241` | 每拍 | 内联 `sqlite3 ~/.facet/tide.db "SELECT COUNT(*) ... bl-tide-dispatcher-inspection--1.1"` | 静态存在性检查，冻结后仍返回 1，实际不碍 |

无调用方的旧脚本（可不处理）：`lane-pool.sh`、`steward-queue.sh`、`engine-lane-guard.sh`、`tide-evidence-sync.sh`（文件面）。