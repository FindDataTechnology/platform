story: none
story_exempt_reason: "一次性事故修复：恢复既有调度判据——createWave 的同舰队互斥本意是防并发写冲突，实测退化成「一个死波次锁死全部派发」。修的是 wave 生命周期泄漏，不新增用户可感知行为。"
---

# Proposal: fix-wave-open-leak — 86 个僵尸 open wave 锁死派发 + 并发撞锁无兜底

## Why（2026-12-16 23:2x 实测）

1. **泄漏**：`wave_ledger` 里 **86 个 status='open'** 的波次（2026-12-12→12-15 残留），
   每支只有 1-5 张卡、卡早已终态，波次从未关闭。它们占着「同 fleet 一支 open 波」的互斥位。
2. **互斥撞车**：所有 `tide-run-backlog` 跑同一 fleet `tide-backlog`；两个派发器并发
   （协调岗 + 并行会话）时，后到的直接 `Error: Fleet tide-backlog already has an open wave`
   ——本轮我自己撞了两次，派发被吞（命令 exit 非零，任务留 offered）。
3. **无自愈**：createWave 只看 status 字符串，不看波次里是否还有活着的工作；
   没有「所有卡终态 → 自动关」的清扫。
4. **非缺陷的边界（实测澄清）**：同 fleet 一支活性波（有 offered/running 卡）的互斥
   是设计正确行为——协调岗与并行会话各自派发时后到者失败是**预期**（一 fleet 一波）。
   本 change 只清僵尸波，不改「一 fleet 一波」语义。

## What Changes

1. **createWave 互斥判定加「活着的工作」条件**：同 fleet 的 open 波里，只有
   **存在 running/offered 卡** 的才算占位者；全终态的僵尸波直接自动 close
   （记 `wave.auto_closed_stale` 事件）后放行。语义：互斥保护的是「并发写同一波」，
   不是「历史字符串」。
2. **清扫脚本 `scripts/tide-wave-sweep.mjs`**：一次性清掉现存僵尸波（dry-run 默认，
   --apply 才写），逐波点名卡状态作证据。
3. **并发兜底**：派发器撞 `already has an open wave` 时，重试一次（200ms 退避，
   覆盖僵尸波被自动关的时间窗）；仍失败则错误信息保留 open wave id 供人看
   （活性波互斥是设计，不做跨波并入——那是更大改动，out of scope）。

## 判据（每条带负例）

1. 单测：造一个 open+全终态卡的僵尸波 → createWave 自动关它并成功开新波
   （事件 wave.auto_closed_stale）；造 open+有 running 卡的波 → 仍拒（互斥不破）。
2. 真数据：`node scripts/tide-wave-sweep.mjs` dry-run 报出现存僵尸波清单（应 ~86 个）；
   --apply 后 open 波只剩有活卡的；`tide-run-backlog` 连续两次并发派发不再撞锁。
3. 负例：running 卡的波绝不被清扫（互斥保护面不缩）。
