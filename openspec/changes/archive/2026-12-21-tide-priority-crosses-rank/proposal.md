---
stories: [us-tide-budget-and-whitelist]
---

# Proposal: tide-priority-crosses-rank — 显式点名的高优卡必须能跨过 MODE_RANK 层

## Why（2026-12-15 巡检实测）

用户 goal 的 change（equip-skill-structure-gate）等了一小时没上 lane。逐层排查：

1. 卡状态正常（queued，无 blocked 依赖）；
2. 无 in-flight（pgrep 干净）；
3. `tide prioritize --level 200` 生效（task_ledger.priority=200 实测）；
4. drive 仍然每拍报 `no free slot this round (ranked beyond top 6)`。

真因在 `rankDispatchable`（scripts/tide-drive.mjs:466）：

```js
(MODE_RANK[a.mode] ?? 9) - (MODE_RANK[b.mode] ?? 9)   // ← rank 是第一排序键
|| (Number(b.priority) || 0) + agingOf(b.changeId) - ...  // ← priority 只在同 rank 内比较
```

`MODE_RANK = { rework: 0, steward: 1, first_dispatch: 2, pool: 3 }`（lib/tide-pool.js:34）
是**模式层**排序，priority 是**同层内部**排序。夜间常态是 rework+steward 轮持续有活，
pool 级卡永远排在其后——**priority=200 不能跨层**。

这是「判据域比名声窄」家族的新例：`tide prioritize` 的名字承诺「调高优先级」，
实际语义只有「同 rank 内提前」。用户 12-13 明示「让他把 priority 调高，优先做
我发的需求」——那个需求今天无法被满足。

MODE_RANK 本身是对的（rework 修坏卡、steward 收已完成的工作都是更急的事），
缺的是**逃生门**：显式 operator 点名的高优卡要能跨层。

## What Changes

- **rankDispatchable 增加跨层逃生门**：priority ≥ `OPERATOR_PRIORITY_FLOOR`
  （默认 100，env `TIDE_OPERATOR_PRIORITY_FLOOR` 可调）的卡，排序键从
  `[MODE_RANK, priority+aging, idle, pending, id]` 变为
  `[跨层标记, priority+aging, …]`——即 operator 显式 >floor 的卡排在任何
  低于 floor 的卡之前，不论 mode。floor 以下的行为完全不变（回归判据钉死）。
- **`tide prioritize` 输出诚实化**：level ≥ floor 时打一行
  「跨层生效：该 change 将排在 rework/steward 之前」；level < floor 时打
  「同层提前：不跨 mode 层」——别让命令名字继续骗人。
- **drive 日志**：跨层生效的 launch 在 `⚡ launched` 行尾标 `[cross-rank]`。

## 判据

1. **单测（纯函数 rankDispatchable）**：
   - 正例：pool 卡 priority=200 排在 rework 卡 priority=0 之前；
   - 负例：pool 卡 priority=50（<floor）仍排在 rework 之后（回归钉死）；
   - 负例：同层内 priority 排序不变（priority=200 的 pool 卡 vs priority=0 的
     pool 卡，前者先）。
2. **真实数据**：当前台账上跑 `node scripts/tide-drive.mjs --dry-run`，
   `equip-skill-structure-gate`（priority=200）必须出现在 launch 列表里且
   带 `[cross-rank]`，而不是 skip。
3. **真跑**：该 change 的一个卡经真 lane 起跑（`fleet=drive-pool-equip-…`），
   `task.claimed` 事件的 role=tide-implementer 落账。

## 不做

- 不改 MODE_RANK 的层序本身（rework → steward → first_dispatch → pool 的
  优先级是用户裁决，12-12/12-13 两次校准过）。
- 不让 aging 跨层（闲置太久只应在本层内加速——跨层老化会让老 rework 卡
  饿死新交付，那是反向事故）。
