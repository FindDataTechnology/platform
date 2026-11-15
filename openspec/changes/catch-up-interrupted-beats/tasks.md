# Tasks

> 状态：**提案阶段**。实现与否取决于产品判断（补出来的过期报告算不算数），
> 见 proposal.md「开关与灰度的取舍」。默认关时不影响任何现网行为。

## 1. 判定（cron.js）

- [ ] 1.1 提取纯函数 `shouldCatchUpInterrupted(task, now, { toleranceMs, minGapMs })`：
  返回 `{ ok, reason }`，reason ∈ `paused | not-interrupted | high-frequency | outside-window | already-caught-up | disabled`。
  验证=单测逐 reason 各一臂（含「小时级判 high-frequency」「几天前的判 outside-window」）。
- [ ] 1.2 cadence 间隔取 `catchUpWindowMs` 同源的网格推算（日频 24h、周频 168h），
  **解析不出时按「不补」**（宁可漏补，不可误补——误补会花钱且发过期报告）。

## 2. 入队（cron.js 载入后调度 pass）

- [ ] 2.1 命中的记录：`t.interruptedCatchUpAt = now`；`t.catchUpPending = true`；`fireTask(id)`；
  一行日志点名 `[cron] Task <id> interrupted beat → catch-up enqueued (gap <gap>)`。
- [ ] 2.2 幂等：`interruptedCatchUpAt` 在场即跳过；与 `interruptionRecordedAt` 分开存，
  两者语义不同（回合行已落 ≠ 已补跑）。
- [ ] 2.3 开关 `PLATFORM_CRON_INTERRUPT_CATCHUP`（缺省 `0`＝关）；关闭时该函数不进任何记录。
- [ ] 2.4 `saveTasks()` 白名单加 `interruptedCatchUpAt`，否则重启即丢标记、补跑套娃。

## 3. 规格

- [ ] 3.1 本 change 的 delta（`specs/agent-fleet-core/spec.md`）已写；`--strict` valid。
- [ ] 3.2 若产品裁决「不补」，则把本 change 归档为 Rejected（在 proposal 里写明理由），
  并把该理由写进 `interrupted-executions-leave-no-turn-row` 那条记忆——避免下次又被当成缺口重提。

## 4. 回归与自证

- [ ] 4.1 `node --test scripts/test-cron-catchup.mjs scripts/test-cron-missed-watermark.mjs`
  + 新用例全绿。
- [ ] 4.2 有效突变：把 `minGapMs` 改成 0 ⇒「小时级不补」那臂必须红；恢复即绿。
- [ ] 4.3 开关关闭态：同一批记录跑 sweep，断言 `interruptedCatchUpAt` 全部为空、零 `fireTask`。
