# tide-pg-sync-multi-exec delta

## ADDED Requirements

### Requirement: PG 桥对多语句查询返回的数组结果归一成单结果形状

`lib/pg-sync-worker.js` SHALL 导出 `coerceQueryResult(result, mode)`：`client.query()` 对多语句 SQL 返回 `Result[]`
时 MUST 取最后一条 Result 转成 `{ changes, lastInsertRowid, rows }`；单条 Result 行为 MUST 与原实现逐值一致；
`rows` 内 json/jsonb 对象 MUST 仍被 `JSON.stringify` 成 TEXT。

#### Scenario: 多语句 DDL 的数组结果不抛错

- **WHEN** `coerceQueryResult([{rowCount:null,rows:[],command:"CREATE"}, ...共 5 条], "run")`
- **THEN** 不抛错，返回 `{changes, lastInsertRowid:null, rows:[]}`；最后一条带 `rows:[{id:7}]` 时返回该行

#### Scenario: 负例——数组未归一化时 crash

- **WHEN** 实现仍按旧代码 `r.rows[0]` 取数组的 `rows`
- **THEN** 抛 `Cannot read properties of undefined`，用例红

### Requirement: PgSyncDatabase.exec 逐条执行多语句 SQL

`lib/pg-sync.js` 的 `PgSyncDatabase.exec(sql)` SHALL 把以 `;` 分隔的多条语句拆开、逐条 `prepare().run()`；
单引号字符串与行注释里的 `;` MUST 不拆。该模块 MUST 导出 `splitSqlStatements(text)` 供测试；单语句时
行为 MUST 与原先一次 `prepare(sql).run()` 等价。

#### Scenario: 五表 DDL 拆成五条

- **WHEN** 对 5 条 `CREATE TABLE IF NOT EXISTS` 的 DDL（poolMain 的形状）调用 `db.exec`
- **THEN** `prepare()` 被调用 5 次、每次语句非空且不含分隔 `;`；语句里 `'a;b'` 不被拆开

#### Scenario: 负例——不拆句则断言红

- **WHEN** 把 `exec` 改回把整段 SQL 交给一次 `prepare(sql).run()`
- **THEN** 5 条 DDL 只调用 1 次 prepare，用例红

### Requirement: tide pool list 在 PG 后端退出码 0

`node scripts/tide.mjs pool list`（`poolMain`）在 `TIDE_PG_*` 台账后端 MUST exit 0 并输出槽位/队列状态，
不得再出现 `Cannot read properties of undefined (reading '0') at syncCall (lib/pg-sync.js:82)`；
SQLite 后端行为 MUST 不变。

#### Scenario: PG 后端 pool list exit 0

- **WHEN** 带 PG env 实跑 `node scripts/tide.mjs pool list`
- **THEN** 退出码 0，输出含槽位与队列状态（改前 02:47 rc=1）

#### Scenario: SQLite 后端回归

- **WHEN** 不带 PG env、对临时 SQLite 台账跑 `node scripts/tide.mjs pool list`
- **THEN** 退出码 0，输出与改前一致