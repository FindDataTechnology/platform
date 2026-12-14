# Tasks

## 1. 字段对齐

- [x] 1.1 类型 `packages/core/src/types/ws.ts:185`：`cron_removed` 由 `{ id }` 改 `{ jobId }`。
- [x] 1.2 消费者 `packages/core/src/store/cron-store.ts:52`：过滤由 `j.id !== m.id` 改 `j.id !== m.jobId`。
- [x] 1.3 生产者 `cron.js:1132`：广播由 `{ type:"cron_removed", id }` 改 `{ jobId: id }`；`server/ws.js:1140` 已是 `jobId`，不动。三处逐字一致。
- [x] 1.4 全仓 grep `cron_removed` 复核：仅 `cron.js`、`server/ws.js` 两个生产者，`ws.ts` 一处类型，`cron-store.ts` 消费，`chat-store.ts:1488` 在忽略名单（`return {}`，不读字段），e2e 仅按事件类型 `collect`、不断言字段。

## 2. 验收

- [x] 2.1 红绿对照：`scripts/test-cron-removed-field.mjs` 向共享 store 发 `{type:"cron_removed", jobId:"job-a"}`，断言 `job-a` 消失、`job-b` 保留。
  - 修复前（store 读 `m.id`）：`actual ['job-a','job-b']`、`expected ['job-b']` ⇒ **RED**（行仍在，复现缺陷）。
  - 修复后：`pass 1 / fail 0` ⇒ **GREEN**。
- [x] 2.2 `openspec validate fix-cron-removed-id-field --strict` 通过。
