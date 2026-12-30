# Tasks: flotilla-pg-schema-scope

## 1. 实现

- [x] 1.1 `agent-runner/flotilla/store.mjs`：`ensureSchema` 用 `(?<!idx_)` 负向后顾只替换表名引用，索引名保持

## 2. 验证（2026-12-31 实测）

- [x] 2.1 补齐 `FLOTILLA_PG_URL` 后修前复现红：`42601 syntax error at or near "."`（`ensureSchema` 内）
- [x] 2.2 `FLOTILLA_PG_URL=postgresql://chengsishi@127.0.0.1:5432/agent_runner_test node --test --test-concurrency=1 agent-runner/test/flotilla-store.test.mjs` → 33/33 pass、0 skip
- [x] 2.3 `WANXING_PG_URI=… FLOTILLA_PG_URL=… node --test --test-concurrency=1 agent-runner/test/*.test.mjs` → 268/268 pass、0 skip

## 3. 备注

- 这条是「skip 掩盖缺陷」的实证：变量一补就红，说明之前的绿灯不代表这条路径被验证过。仓内回归跑 agent-runner 测试时必须同时给 `FLOTILLA_PG_URL` 与 `WANXING_PG_URI`，否则会出现「看起来 268 条全绿、其实 2 条被 skip」。
