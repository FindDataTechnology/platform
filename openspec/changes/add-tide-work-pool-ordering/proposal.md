---
story: none
story_exempt_reason: "tide 调度机制面（池序与槽位算数），产品故事由 tide 蓝图另行承接"
---

# 工作池读面：池序与槽位算数

## Why

台账 `listTaskLedger` 的排序是 `priority DESC, created_at, task_id` —— 这是**建卡序**，不是**池序**。拿它当池子读数会同时错两件事：

- **工作次序错**：一张 `queued` 的高优卡排在一张 `running` 的低优卡前面。调度侧看「池里第一张」时，读到的是一个还不能跑的任务。
- **槽位算错**：`blocked` 卡在 `TASK_ACTIVE_STATES` 里，若按「活跃任务数」算 ceiling，一张卡死的卡会一直扣住本该给 ready 的额度，池子看着满、实际空转（12-12 b7 22:35 的 L3 只解决了跨 mode 抢占，池内 blocked 占位没解决）。

调度岗和人都需要一个**只读**的问题答案：现在池里有什么、按什么次序、还剩几个槽。没有这个面，每次判断都要临场拼 SQL，且拼法各写一份。

## What Changes

- 新增 `lib/tide-pool.js`：把台账行投成池读面的纯函数（`POOL_RANK` / `POOL_STATES` / `rankPoolRows` / `splitPoolRows` / `poolCeiling` / `reservedSlots` / `poolSlots` / `poolFaceView`）+ 唯一 IO 入口 `readPoolFace`。
- 新增 `scripts/tide-pool.mjs`：`tide pool [--wave] [--db] [--json]`，纯读，无副作用；blocked 单列并标注「不占池槽」。
- `scripts/tide.mjs` 接线：`TIDE_COMMANDS` / `TIDE_SCRIPTS` / 内联 loader / usage / dispatch 五处同名登记。
- `scripts/build-facet-tide.mjs` 的 `CLOSURE` 加入 `tide-pool.mjs`，否则安装版 `tide pool` 会 `ERR_MODULE_NOT_FOUND`（本仓复发最高的形态）。
- 新增 `lib/tide-pool.test.js`（11 条）：纯函数次序 + 槽位边界 + **真 sqlite** 读面（真建波次、真 offer/claim/start/settle(blocked)）。

判据（可判红的负例）：同一份输入，旧读法（台账序）给出 `queued-high` 在前，池读法给出 `running-low` 在前；两者相同即本判据在真实形状上触发不了。

## Capabilities

- `tide-task-allocation`（ADDED：工作池读面按池序排序，blocked 不占池槽）

## Impact

- 只增只读面，不改台账写入、不改调度决策路径（`tide drive` 的 mode 排序不动）。
- 新 CLI 动词 `pool` 需要同时进 bundle CLOSURE，否则只在源码树可用。
