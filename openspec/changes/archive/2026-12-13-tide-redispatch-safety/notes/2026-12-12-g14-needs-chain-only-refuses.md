# G14：backlog runner 的 needs 链只有「拒」没有「推」（与 G13 必须同修）

> 取证：finddata-b7（2026-12-12）。协调者落档。

## 实证

jobseeker change：1.1 done 且 gate pass（17:17:49，codeOrigin=source），同一波内
1.2（needs=[1.1]）留在 queued，波次随即关闭（`done=1 queued=2/3 [closed]`）。
今晚每一波都是这个形态（1.1 跑完、2/3 永远 queued 关波）。

## 结构锚点（`scripts/tide-run-backlog.mjs`）

对 `const offeredNow = listTaskOffers(...)`（:1224）之后 14KB 代码段静态计数：

- `listTaskOffers` 出现 1 次（即快照本身）
- `offerTask` 出现 0 次
- `while (` 出现 0 次

即 settle 后没有任何再取/再 offer 的路径；`for (const { task, sessionId } of admitted)`
结束后直接 closeWave。`lib/wave-ledger.js offerTask` 对 needs 未满足只拒（写
`task.needs_dangling` 事件，行为本身正确），但无人再对 queued 卡重试。

## 联动后果（G13 组合）

想推进 1.2 唯一办法=整波重派 → 触发 G13（done 卡被 reclaim 重置）→ 1.1 白跑且
有被踩掉 done 的风险。**多卡 change 在当前实现下：要么不推进，要么踩掉已完成事实。**

## 修法（并入本 change 1.4）

主循环改多轮：每轮 settle 后对所有 queued 卡尝试 `offerTask`（needs 满足者转
offered）；若 `listTaskOffers` 非空且本轮有产出 → 继续下一轮；无可推进或达
`--max-rounds`（默认 10）→ 收尾。G13 的 done-skip 与第二轮 built 列表配套。

## 验收（真跑）

jobseeker change 用**一条 dispatch 命令**跑完 1.1→1.2→1.3 三卡（1.1 已 done，
正好同时验证 G13 skip + G14 推进）。

## 实现落点（2026-12-12 本卡）

- `scripts/tide-run-backlog.mjs:451` `nextBacklogRound()`：纯函数四态
  `drained / max_rounds / no_output / continue`（drained 优先于 max_rounds：
  最后一轮恰好跑干净按 drained 收尾）。
- `scripts/tide-run-backlog.mjs:425` `offerQueuedCards()`：只对 wave 内
  `queued` 卡各试一次 `offerTask`（needs 门仍由 offerTask 自己判：
  `needs_pending` 如实报，`needs_dangling` 打一行错而不静默等待）。
- 主循环 `:1406`：`--limit` 限定每轮、`--max-rounds`（默认 10）限定整 run；
  每轮 settle 后 `:1537` 再取；第二轮起只读 `listTaskOffers`，done 卡不在其中
  （与 1.1 skip_done 配套，不会被复位）。
- 预算拒绝的卡进 `refusedThisRun`：本 run 内不再重试，保持 offered 交下一次
  run（`test/tide-budget-enforcement.test.mjs` 钉着「第 4 条留 offered」）。
- 本 lane 未烧模型回合；上面「验收（真跑）」由下一次真实 dispatch 的
  `rounds:` / `needs 链推进 N 张卡转 offered` 行收口。

