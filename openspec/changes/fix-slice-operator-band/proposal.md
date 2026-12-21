---
stories: [us-tide-dispatch-resilience]
---

# Proposal: fix-slice-operator-band

## Stories

- us-tide-dispatch-resilience

## Why

`rankDispatchable` 把"操作者显式优先级"做成第一键（`band = priority >= TIDE_OPERATOR_PRIORITY_FLOOR` 排前面），注释也写明"跨过 mode 层"。但名额分配 `sliceRound` 随后**按类别重排**：

```js
const planned = [...rescues, ...chosenRework, ...chosenOther];
```

于是 operator band 只影响 `others` 内部的先后，排不到 rescue / rework 前面。

实测 2026-12-20（`tide drive --dry-run --json`，`TIDE_SESSION_MAX_LIVE=40` 只读放宽）：`add-multi-host-fleet` 三张卡 `priority=200`，`free=33` 时 `planned` 里仍排第 6——前 4 个是 plan-gap rescue，接着 2 个 rework。操作者提了 200 的优先级，实际一个名额都没抢到，这就是"加急了却不动"的第二个根因。

## What Changes

- `sliceRound` 在 `rescues` 之后、`rework` 之前插入 **band-0 项**（`priority >= operatorPriorityFloor()` 且不属于 rescue），每项独立占名额（`operatorCap = min(band0.length, cap)`）。
- 剩余名额照旧按 `reworkShare` 下限保护分给 rework / 其余，保证：band-0 不为空时 rework 不被完全饿死（至少 1 个），band-0 为空时逐字节回到今天的分配。
- `capacityDeferred` 的具名 skip 文案保持，新增 band-0 被名额挤掉时的独立原因 `operator_band_out_of_slots`（可见，不静默）。

## Impact

- 代码：`scripts/tide-drive.mjs`（`sliceRound`）、`scripts/test-tide-drive.mjs`（新增 2 例：band-0 越过 rework；band-0 为空时分配不变）
- 不改 `rankDispatchable`：排序键保持，本 change 只修"分名额时把 band 丢了"这一环
- 风险：band-0 大量出现会把 rework 挤到下一拍（有下限保护 + 具名 deferred，可观测）；回滚为单函数改动
