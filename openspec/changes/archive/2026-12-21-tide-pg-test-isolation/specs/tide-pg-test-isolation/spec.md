# tide-pg-test-isolation delta

## ADDED Requirements

### Requirement: 显式 sqlite 台账路径压过 PG 环境（测试隔离）

当调用方显式给出**非生产默认台账文件**的 sqlite 路径（CLI 显式 `--db <file>`，或
`configureWaveLedgerDb(file, { explicit: true })`）时，该进程 SHALL 走 SQLite 后端且 MUST NOT
连接 Postgres——即使进程环境里带着 `TIDE_PG_*` / `PG_*` / `*_DATABASE_URL`。未显式传路径（或传的
恰是生产默认台账文件）且 PG 环境存在时，仍 SHALL 走 PG（线上行为不回归）。环境变量
`TIDE_LEDGER_BACKEND=sqlite` SHALL 强制关闭 PG 分支（`pgUrl()` 返回 null）。

#### Scenario: A1 毒化 PG 环境下旧测试仍走临时 sqlite 并全绿

- **WHEN** 进程环境带 `TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=1 TIDE_PG_DATABASE=tide`（不可达的毒化 PG），
  运行 `node --test server/tide-task-plan.test.js` 或 `node --test scripts/test-story-exemption-refusal.mjs`
- **THEN** 两条测试全绿，不连 PG（临时 sqlite 夹具建在各自 tmp 目录、测试内子进程 env 已清 PG 变量）；
  若把 `configureWaveLedgerDb` 还原为 PG 优先旧行为，则毒化 env 下测试连接失败变红

#### Scenario: A2 显式 --db 走临时 sqlite；无 --db 仍走 PG

- **WHEN** 毒化 PG 环境下执行 `node scripts/tide.mjs --db <tmp>/x.db list --all --json`
- **THEN** 命令成功、临时 sqlite 文件被建表落数据，不连 PG；同环境下不带 `--db` 时 `pgUrl()` 仍返回
  由 `TIDE_PG_*` 拼出的 PG URL；设 `TIDE_LEDGER_BACKEND=sqlite` 时 `pgUrl()` 返回 null

### Requirement: 破坏性 DDL 护栏

`lib/pg-sync.js` 执行任何 SQL 之前 SHALL 过一道纯函数守卫：语句匹配 `DROP COLUMN` / `DROP TABLE` /
`TRUNCATE` 时，若目标库名不以 `_test` 结尾且 `TIDE_PG_ALLOW_DESTRUCTIVE` 不等于 `1`，MUST 抛错并拒绝
执行；`_test` 库或显式放行 env 才放行；非破坏性语句（含 `ALTER TABLE … ADD COLUMN IF NOT EXISTS`、
常规 SELECT/INSERT/UPDATE）恒放行。

#### Scenario: A3 生产库名上的 DROP COLUMN 被拒绝

- **WHEN** 守卫纯函数收到库名 `tide`、语句 `ALTER TABLE task_ledger DROP COLUMN kind`、未设
  `TIDE_PG_ALLOW_DESTRUCTIVE`
- **THEN** 抛错（调用层不执行该语句）；库名 `tide_test` 或 `TIDE_PG_ALLOW_DESTRUCTIVE=1` 时放行；
  `ALTER TABLE task_ledger ADD COLUMN IF NOT EXISTS foo text` 恒放行