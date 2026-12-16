# tide-ci-pending-skip-blind — ci 待判的跳过不许把未提交交付锁死

（机制缺陷，2026-12-16 实撞；tide 蓝图最接近的故事：us-tide-card-lifecycle-intervention）

## Why（实测形态）

`memory-knowledge-promotion` 1.1：doubao 两轮 turn_timeout 后，第三轮（claude）把交付
写进了 lane 树（`test/knowledge-promote.test.js` 6.4K + 两个源文件改动，本地测试
2/2+4/4+3/3 绿）但回合结束时 collector 没提交（why 待查：回合以 timeout 收尾时
slot 的收编路径被跳过）。卡的 gate 是 `unknown` 缺 `[ci]`——lane 分支永远等不到
platform 的 CI 判词。于是 `skip_ci_pending` 把它当成「等 CI 的已判卡」：

- 重派时 skip（「等 CI 判词——跳过重跑」），交付永远不被提交；
- reader 的 ci 判据锚在 `delivery_pushed`/main 上的 tide 提交——都没有；
- guard 按纪律把行 cancel 后 requeue，仍是同一循环。

结果：**一份验证绿的交付被三套机制各跳过一次，卡死在 ready**。

## What Changes

1. `skip_ci_pending` 的前置增加「交付已入库」断言：卡在 skip 前检查 lane 树是否有
   未提交的非运行时改动（与 collector 的 pre_existing_dirt 判据同源）；有则
   **不许 skip**，落 `task.delivery_uncollected` 事件并走正常 reclaim 路径（重派或
   由协调岗收编），gate 原因改具名 `gate_missing_ci_but_delivery_uncollected`。
2. collector 的 timeout 收尾路径补一次收编尝试：回合 verdict=timeout 但有
   changedFiles 时，仍提交白名单内文件（现状实测跳过了这一步）。
3. **负例**：无交付的纯等 CI 卡（collector 已提交、delivery_pushed 在案）行为不变——
   skip 语义保留。

## Out of Scope

- 不改 CI 判据锚解析（reader 侧的 fix-judge-tree-lane-runwud 已覆盖）。

## 现场证据

- 卡：bl-memory-knowledge-promotion--1.1（lane 树 e380f1a 协调岗收编前状态）
- 事件轨迹：15:35 requeue→16:06 skip_ci_pending（当时树内已有全部交付面）
