---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：tide 调度器自身的 offer→claim 交接缺陷（用户 goal：反过来优化 tide）"
---

# Proposal: tide-offer-claim-window

## Why（2026-12-17 05:0x-05:2x 实锤）

`gate-snapshot-pin-discipline` 的 review-verify 卡连续 **9 次**派发全部报
`budget=ledger_contended`，但台账零活跃 claim、写锁 20ms 内可得——「竞争」是谎报。

真实失效链（event trail 实证）：
1. dispatch run 把卡 `queued→offered`（`segment_worker.card`）；
2. 该 run 在 worker 领取前收尾，`closeWave(force)` 把它当「stale offered」按
   `task.stale_offered_reclaimed`（ageMs≈29s）打回 `queued`；
3. 下一 run 收养孤儿重新 offer——窗口再次错过，循环 9 次；
4. 直接调 `claimTask` 暴露真相：`{"code":"not_offered"}`——而调用侧只按
   `stage==="claim"` 归类，把 `not_offered` 记成 `ledger_contended`。

两处缺陷：
- **A. 归因谎报**：`claim` 阶段的非竞争失败（not_offered/assigned_elsewhere/
  cluster_locked）全部记成台账竞争，把「波次交接没接上」误诊成「锁打架」，
  排障方向被带偏（本夜 2 小时）。
- **B. offer→claim 交接窗口无保证**：offer 由 sweep 轮发出、claim 由 segment
  worker 在另一时刻发起，中间夹着 closeWave 的 stale 回收——没有任何一方保证
  「卡停在 offered 直到 claim 到达或被显式拒绝」。

## What Changes

1. `commitDelivery` 同级：`tide-run-backlog` 的 claim 失败分类透传真实 code
   （`task.ledger_contended` 只留给真正的 SQLITE_BUSY；其余具名落事件）。
2. `closeWave` 的 stale-offered 回收加「刚 offer 的不收」最小龄期（>120s）或
   「本 run 发起过 offer 的卡不收」——回收针对真滞留，不打断进行中的交接。
3. 回归：真实台账形状的注测（offer 后 30s 内 close 不回收；not_offered 不记
   contended；SQLITE_BUSY 仍记 contended）。

## 判据（能在真实数据上变红）

- 负例自证：构造 offered 卡 30s 时 closeWave → 卡仍 offered（现行为会打回）。
- `claimTask` 返回 not_offered 时事件名是 `task.claim_not_offered` 而非 contended。
