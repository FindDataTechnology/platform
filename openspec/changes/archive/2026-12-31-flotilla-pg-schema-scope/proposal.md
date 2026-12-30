---
lane: fix
---

# Change: flotilla-pg-schema-scope

## Why

`agent-runner/test/flotilla-store.test.mjs` 的「postgres: real server, same four-state fence」一直按 `FLOTILLA_PG_URL` 是否设置决定是否 skip，而 CI/本机全量回归都没设这个变量，于是这条「真实 PostgreSQL 上的四态围栏」从来没跑过。把它按「缺环境就补齐而不是 skip」的原则真跑一遍，立刻红在 `42601 syntax error at or near "."`：`createPostgresStore().ensureSchema()` 用 `ddl.replace(/flotilla_sessions/g, table)` 把**索引名**也替换了，`idx_flotilla_sessions_tenant` 变成 `idx_public.flotilla_sessions_tenant`，PostgreSQL 直接语法报错。也就是说这个 PG 后端的建表路径在真实服务器上从未成功过——「声明了但没真生效」的典型。

## What Changes

- `agent-runner/flotilla/store.mjs`：`ensureSchema()` 只替换**表名**引用（`/(?<!idx_)flotilla_sessions\b/g`），索引名保持原样（索引名本就按 schema 作用域，不会冲突）。
- 真跑取证：`FLOTILLA_PG_URL=… node --test --test-concurrency=1 agent-runner/test/flotilla-store.test.mjs`。

## 判据口径（2026-12-31 实测）

- 修前（补齐 `FLOTILLA_PG_URL` 真跑）：`postgres: real server, same four-state fence` ✖ `syntax error at or near "."`（`ensureSchema` 抛 42601）
- 修后：该文件 `tests 33 / pass 33 / fail 0 / skipped 0`
- 全量回归（`AGENT_RUNNER`+`FLOTILLA` PG URL 都设置）：`node --test --test-concurrency=1 agent-runner/test/*.test.mjs` → `tests 268 / pass 268 / fail 0 / skipped 0`

## 已知遗留

- 该用例仍按 `FLOTILLA_PG_URL` 决定是否 skip：本地开发者无 PG 时仍会 skip。已把「必须带 PG 跑」纳入本仓回归口径（见 tasks 备注），但未改测试自身的 skip 条件以避免在无 PG 环境下强迫开发者装库。
