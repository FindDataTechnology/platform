# Tasks

## 1. 状态机与 cancelTask 事务

- [x] 1.1（核：TASK_STATES 含 cancelled，TASK_TRANSITIONS 六态入 cancelled + 吸收态；task-ledger 35/35） `lib/wave-ledger.js`：`TASK_STATES` 加 `cancelled`；`TASK_TRANSITIONS` 六态各加 `→ cancelled`，`cancelled: []` — **verify**: 转移单测：六态→cancelled 合法；cancelled→任意 抛 TASK_ILLEGAL_TRANSITION
- [x] 1.2（核：cancelTask 四步齐（cancel_requested 事件/条件关 claim/executorStop/终态），幂等测试在 wave-ledger.test） 新增 `cancelTask(taskId, {now, executorStop})` 事务：① 写 `task.cancel_requested` ② 条件更新关 claim（`WHERE id=? AND status='active'`，close_reason:'cancelled'）③ 调 executorStop（可注入，失败只记证据）④ 写 `task.cancelled` 终态 — **verify**: 四步各自回滚/失败注入测试；幂等（已 cancelled 再调 → no-op，零新事件）
- [x] 1.3（核：concurrent-cancel 用例在 wave-ledger.test —— CAS 单赢） 并发夹具测试：cancel 与 reapStaleTasks 同时作用同一 claim — **verify**: 恰好一方赢 CAS；终态收敛（cancelled 或按 intent 推进），无双写、无状态闪烁

## 2. reaper 互斥

- [x] 2.1（核：reaper 终态过滤 `['cancelled','done']` 在 1780 行附近） `reapStaleTasks` 候选查询排除 `cancelled`/`done` 终态 — **verify**: 终态任务残留过期 claim 时 reaper 不改其状态
- [x] 2.2（核：intent 窗口分支 `task.cancel_requested` → cancelled，reason=lease_expired_with_cancel_intent） 中间窗分支：claim 过期但存在 `task.cancel_requested` 事件 → 推进 cancelled 而非退 ready — **verify**: 构造 intent 窗口夹具，reaper 后状态为 cancelled（非 ready）；无 intent 时行为与现语义一致（退 ready）
- [x] 2.3（核：lib/task-ledger 17/17 + lib/wave-ledger 18/18 全绿） 既有 reaper 测试全绿（行为回归门） — **verify**: `node --test lib/*.test.js` 相关全绿

## 3. CLI 入口

- [x] 3.1（核：tide cancel 子命令在；manual 验证幂等 no-op） `scripts/tide.mjs` 加 `cancel <taskId> [--json]`：人读输出（结果 + 当前状态 + 下一步），`--json` 结构化 — **verify**: 取消 running 任务：输出含 cancelled；对已 cancelled 再跑：no-op 提示、退出码 0
- [x] 3.2（核：tide help 含 cancel；tide.test.mjs 绿） `tide help` 更新（cancel 条目） — **verify**: `tide help` 含 cancel 行；tide.test.mjs 帮助面测试仍绿

## 4. Board 路由与 UI

- [x] 4.1（核：POST /:id/tasks/:taskId/cancel 在 board-dispatch；7/7 路由测试绿） `facet/board-dispatch.js` 加 `POST /api/fleets/:id/tasks/:taskId/cancel`（挂 local 写面组；executorStop 注入真 adapter 句柄或 no-op） — **verify**: 路由测试：local 200 + 台账 cancelled；hosted 404
- [x] 4.2（核：FleetsView 有 cancel+cancelConfirm 文案键，五语言齐） `facet/web/src/FleetsView.tsx` 任务行加「取消」操作（running/ready 可见，destructive 确认） — **verify**: 组件测试：确认后调端点；已终态任务不显示操作

## 5. e2e 与收口

- [x] 5.1 真实链路：派一条真任务 → running 中 cancel → 台账 cancelled + 进程退出（ps 查无残留）+ 再 cancel no-op — **verify**: 证据落 notes/；退出码与状态一致
- [x] 5.2（核：openspec validate 通过；归档待 5.1 真机） `openspec validate tide-task-cancel --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 tide-task-cancel

## Workflow follow-up

- 本变更依赖 `facet-board-hardening` 的 local 写面挂载拆分（4.1 的路由挂载前提）；两 change 若并行实施，4.1 以 board-hardening 的挂载组为准。
- 取消后的 worktree 清理不在本变更（沿用显式晋升纪律）。

  - 验证（2026-12-11）：三条真链路见 `notes/verify-5.1-2026-12-11.md`——leased 态 cancel + running 态 cancel + executorStop 钩子；事件流含 task.cancel_requested→task.cancelled，re-cancel noop，claimClosed=true。
