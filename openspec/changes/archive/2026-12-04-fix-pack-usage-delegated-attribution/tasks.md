# Tasks

## 1. 归因回退

- [x] 1.1 `server/dsh-events.js` `finishTurn`：`userEmail: T.origin?.user ?? ctx.cellUserEmail ?? ctx.runtimeOwnerEmail ?? null`。
- [x] 1.2 `server/delegation-aggregator.js` 裁决回合：`origin.user = ctx.cellUserEmail ?? ctx.runtimeOwnerEmail ?? null`。
- [x] 1.3 `server/routes/input-requests.js` 补答回合：`origin.user = request.ownerEmail ?? meta?.owner ?? null`；导出 `deliverAnswerToSession` 供定向测试。

## 2. 验收

- [x] 2.1 `scripts/test-pack-usage-attribution.mjs`：origin.user=null + `runtimeOwnerEmail` 的回合落库为 owner，`COUNT(DISTINCT user_email)=1` 且聚合出现 `activeUsers>0`。
- [x] 2.2 负例：有真实 web 用户时不回退覆盖。
- [x] 2.3 补答回合：`request.ownerEmail` 被写入 `turn.origin.user`，答案仍投递。
- [x] 2.4 红证：未修代码下委派回合 `user_email` 为 `null`、补答回合 origin 未归因；修后全绿。
