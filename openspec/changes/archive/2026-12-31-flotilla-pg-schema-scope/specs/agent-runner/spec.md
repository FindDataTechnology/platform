# agent-runner Specification

## ADDED Requirements

### Requirement: PostgreSQL 后端的 schema 创建在真实服务器上可用

`createPostgresStore({pool, schema}).ensureSchema()` MUST 在真实 PostgreSQL 上成功创建该 schema 下的 flotilla 会话表与索引；把表名限定到 schema 时 MUST NOT 改写索引名（改写索引名会导致 `42601` 语法错误，使该后端在真实服务器上从未建表成功）。

#### Scenario: 真实 PostgreSQL 上四态围栏与建表同一条路径通过

- **GIVEN** `FLOTILLA_PG_URL` 指向真实 PostgreSQL
- **WHEN** 运行 `FLOTILLA_PG_URL=… node --test --test-concurrency=1 agent-runner/test/flotilla-store.test.mjs`
- **THEN** 退出 0：`ensureSchema` 建表建索引成功，四态围栏用例与其余用例 33/33 pass、0 skip
