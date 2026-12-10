# Tasks

## 1. 通知纯函数与写函数

- [ ] 1.1 `lib/tide-notify.js`：纯函数 `buildTideTerminalNotice({task, event, owner})` 返回行形状（source:"tide"/recipient_kind:"human"/ref_json/action_json/title/body）——覆盖 cancelled/blocked/gate-pass-done 三类，中间态返回 null — **verify**: 单测三类形状逐字段断言；中间态（offered/running/ready）返回 null
- [ ] 1.2 薄写函数 `notifyTideTerminal({db, task, event, owner})`：复用 `createNotificationStore`；内部 try/catch，失败 `console.warn` 带 taskId+error — **verify**: 写失败注入（mock db 抛错）时 warn 可见、不抛出；成功路径行落表

## 2. dispatcher 接线

- [ ] 2.1 `server/tide-dispatch.js`：gate verdict=block 结算后发 blocked 通知；gate pass 结算后发 done 通知 — **verify**: 集成测试：跑一次 settle→inbox lane（`readNotifications`）出现对应行
- [ ] 2.2 通知失败不影响结算（事务外调用） — **verify**: 注入通知失败，任务状态仍正确推进；响应成功

## 3. cancel 接线（依赖 tide-task-cancel；未落地时先跳）

- [ ] 3.1 cancel 路径在落 `task.cancelled` 后发 cancelled 通知 — **verify**: cancel 一条任务→inbox 出现行

## 4. 兼容与收口

- [ ] 4.1 既有 broadcast 测试全绿（零读面/零表改动） — **verify**: `node --test lib/broadcast-store.test.js` + inbox 相关测试全绿
- [ ] 4.2 recipient 注入：local=`owner@local`；hosted 取 fleet owner — **verify**: 两模式测试各一
- [ ] 4.3 `openspec validate tide-notify-on-terminal --strict` + 归档 — **verify**: 退出码 0

## Workflow follow-up

- 3.x 依赖 tide-task-cancel 的 cancelled 终态；若两 change 并行，3.x 在该 change 落地后补。
- 外发通道（邮件/IM）不在本变更。
