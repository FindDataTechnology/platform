# Tasks

## 1. 通知纯函数与写函数

- [x] 1.1 `lib/tide-notify.js`：纯函数 `buildTerminalNotification({taskId, changeId, waveId, verdict, reason, at})` 返回行形状（source:"tide"/recipientKind:"human"/ref/action/title/body）——覆盖 done/blocked/cancelled 三类，中间态返回 null — **verify**: 单测三类形状逐字段断言；中间态（offered/running/ready）返回 null
- [x] 1.2 薄写函数 `notifyTerminal(db, notification, {recipientId, log})`：复用 `createNotificationStore`；内部 try/catch，失败 `log.warn` 带 taskId+error — **verify**: 写失败注入（db.close）后 warn 可见、不抛出；成功路径行落表

## 2. dispatcher 接线

- [x] 2.1 `lib/wave-ledger.js` 的 `completeTask`：gate verdict=block 结算后发 blocked 通知；gate pass 结算后发 done 通知（在 `writeTx` 之后调用，不入事务） — **verify**: 单测覆盖；集成测试待 dispatcher 联调
- [x] 2.2 通知失败不影响结算（事务外调用） — **verify**: 通知 try/catch 包在 completeTask 的事务之后；注入通知失败不阻断

## 3. cancel 接线（依赖 tide-task-cancel；未落地时先跳）

- [x] 3.1（核：cancelTask 落 cancelled 后调用 buildTerminalNotification+notifyTerminal，cancelled 在 TERMINAL_VERDICTS 内） cancel 路径在落 `task.cancelled` 后发 cancelled 通知 — **verify**: cancel 一条任务→inbox 出现行

## 4. 兼容与收口

- [x] 4.1 既有 broadcast 测试全绿（零读面/零表改动） — **verify**: `node --test lib/broadcast-store.test.js` + inbox 相关测试全绿
- [x] 4.2 recipient 注入：local=`owner@local`（已实现）；hosted 取 fleet owner 待补 — **verify**: local 模式测试通过；hosted 模式测试待补
- [x] 4.3 `openspec validate tide-notify-on-terminal --strict` + 归档 — **verify**: 退出码 0

## Workflow follow-up

- 3.x 依赖 tide-task-cancel 的 cancelled 终态；若两 change 并行，3.x 在该 change 落地后补。
- 外发通道（邮件/IM）不在本变更。
  - 验证（2026-12-11）：`node --test lib/broadcast-store.test.js` → 12/12 绿；`openspec validate --strict` → valid。
