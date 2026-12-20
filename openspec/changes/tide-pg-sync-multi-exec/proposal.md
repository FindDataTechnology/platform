---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：tide pool list 等池控制动词在 PG 台账后端必崩（pg-sync 桥不认多语句查询返回的数组），是巡检必采项的机制修复"
---

# Proposal: tide-pg-sync-multi-exec — pg-sync 桥认多语句 exec：tide pool list 在 PG 后端不再崩

## Why（2026-12-20 02:47 巡检 #20 实测；#19/#20 连续两轮 P1）

- `tide pool list` 在 PG 台账后端 rc=1：
  ```
  tide: Error: Cannot read properties of undefined (reading '0')
      at syncCall (file:///Users/chengsishi/finddata/paas-tide/lib/pg-sync.js:82:23)
      at PgSyncStatement.run (lib/pg-sync.js:125:27)
      at PgSyncDatabase.exec (lib/pg-sync.js:93:40)
      at poolMain (scripts/tide.mjs:2109:8)
  ```
- 根因：`poolMain` 用一条 `db.exec(\`CREATE TABLE ...; CREATE TABLE ...; ...\`)` 建 5 张 `pool_*` 表；
  `PgSyncDatabase.exec(sql)` 直接 `prepare(sql).run()` 送进 worker → `client.query(sql, [])` 对多语句 simple query
  返回 `Result[]` 数组 → `lib/pg-sync-worker.js:61` 的 `r.rows[0]` 对数组取 `.rows` 得 undefined →
  抛 `Cannot read properties of undefined (reading '0')`。
- 影响：`tide pool list / promote / pause / drain` 等池控制动词在 PG 后端全不可用（巡检 #19、#20 连续两轮报 P1）。
- 判别：`lib/pg-sync-worker.js:58` 的 `const r = await client.query(sql, req.params ?? [])` 之后直接 `r.rows[0]`；
  `lib/pg-sync.js:93` 的 `exec(sql) { return this.prepare(sql).run(); }` 没有拆多语句。

## What Changes

1. `lib/pg-sync-worker.js` 导出 `coerceQueryResult(result, mode)`：`client.query()` 返回 `Result[]`（多语句）时
   取最后一条 Result 转成 `{ changes, lastInsertRowid, rows }`；单条 Result 行为与原实现逐值一致；
   `rows` 内 json/jsonb 对象仍 `JSON.stringify` 成 TEXT。
2. `lib/pg-sync.js` 的 `PgSyncDatabase.exec(sql)` 先按引号/注释感知的 `splitSqlStatements(text)` 拆句、
   逐条 `prepare().run()`；导出 `splitSqlStatements` 供测试。单语句时与原一次 `prepare(sql).run()` 等价。
3. 新增 `scripts/test-pg-sync-multi-exec.mjs` 单测（A1–A4 + 负例），完全离线（import 纯函数 + stub prepare，不连真 PG）。

## Out of Scope

- 不动 SQLite 后端 `better-sqlite3` 的 exec；
- 不改 `poolMain` 的 DDL 本身；不改 `tide pool promote/resume` 等语义；
- 不动泳道/台账读写语义。

## Acceptance

- `node --test scripts/test-pg-sync-multi-exec.mjs` 绿；
- 合并后主树带 PG env 实跑 `node scripts/tide.mjs pool list` 须 exit 0（改前 rc=1）。