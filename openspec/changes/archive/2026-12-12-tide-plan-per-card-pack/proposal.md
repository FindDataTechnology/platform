---
story: none
story_exempt_reason: "已归档机制 change——机制面，不承诺用户可见行为"
---

# 提案：tide-plan-per-card-pack —— 卡级 pack 绑定（tide 处理 pack 类项目机制 G1）

## Why

用户明示 tide 必须形成「处理 pack 类项目的机制」（建蓝图 → 规划迭代 → 执行），jobseeker pack 只是首个用户。2026-12-12 b7 的真跑取证出四缺口，本 change 收 G1：

- `scripts/tide-run-backlog.mjs:150` `let packRef = arg("pack", null)` 是**整趟 run 级**；`:817` `agentForTask` 只选 agent 不选 pack。一个 wave 只能绑一个 pack。
- 后果：「蓝图波（构造师包三岗）→ 差距 → 实施波（六岗包）」被迫拆两波，**跨波之间没有 needs 链，状态不可见**；且同 fleet 缺省 lane 串行（`wave-ledger` open-wave guard，复跑：对同一 fleet 发第二波 dry-run 报 `already has an open wave`）——连并行规划都不可能（b7 提供的第三证据坐标）。
- 用户期待的形态：一份 tasks.yaml 计划里，蓝图卡绑构造师包、实施卡绑六岗包，**在同一波内按 needs 链推进**。

## What Changes

- **tasks.yaml 卡级 `pack:` 字段**（可选；缺省回落 `--pack`）：计划契约里每张卡可声明 `pack: <packId>` + `agent: <preset>`，派发器按卡传给 `facetChatArgs`（`scripts/tide.mjs facetChatArgs` 的 `packRef/agentId` 已是参数，只需按卡取值）。
- **run-backlog 接线**：dispatch 循环（`scripts/tide-run-backlog.mjs` 的 `dispatchTask` 调用点）从卡字段取 pack/agent，`--pack` 保留为全 run 缺省；卡级未声明时行为与现在逐字节一致。
- **plan 校验**：`server/tide-task-plan.js` 的 tasks.yaml 校验接受 `pack`/`agent` 字段（形状校验：字符串、非空；pack 存在性不在此校验——那是运行时的事）。
- **G5 随手修**：`tide list --json` 的卡面投影带出 `role`（与 `tide show` 的事件读面一致——b7 复现：`tide list --wave ... --json` role=None 而 `tide show` 事件里 role=hc-architect；一行修：list 投影读 `taskRoleOf` 同源字段）。

## Impact

- 受影响：`scripts/tide-run-backlog.mjs`、`server/tide-task-plan.js`（plan 校验）、`scripts/tide.mjs`（list 投影）、`lib/wave-ledger.js`（如卡字段需入 card.source.tide，已有先例）。
- 兼容：卡级字段全可选；不声明时行为逐字节不变（含现有全部测试）。
- 验收：fixture tasks.yaml（两卡绑不同 pack）派发后两卡的 `card.source.tide.pack` 各自正确；`tide list --json` role 非空。

## Stories

- 无（机制 change；beneficiary 是 b7 的 jobseeker 蓝图波）。
