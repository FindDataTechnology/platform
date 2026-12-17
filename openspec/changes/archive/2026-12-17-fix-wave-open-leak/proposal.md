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
4. **活波互斥也锁死新 change（实测 12-16 00:0x）**：`backlog-1797345229594-hrf34x`
   里的 fix-judge-tree 1.1 offered **70 分钟**没被派（预算 live 11>7 饿死），
   而它占着互斥位让 `fix-wave-open-leak` / `memory-knowledge-admin-surface` 等
   **完全不同的 change 连波都开不了**。三缺陷叠死锁：预算满→卡 offered 不派→
   波不关→新 change 派不进。「一 fleet 一波」的本意是同 change 的卡在一个波里
   串 needs，不是「全 fleet 只能有一个 change 在途」——互斥粒度应为
   **(fleet, change)** 而非 fleet。

## What Changes

1. **互斥粒度改为 (fleet, change)**：createWave 带 change 范围；同 fleet 同
   change 的 open 波存在才拒（串 needs 的语义面）；同 fleet 不同 change 各自开波。
   createWave 的旧调用（不传 change）保持现行为（兼容）。
2. **僵尸波自动关**：判定时不看历史字符串，同 fleet 同 change 且全终态卡的 open
   波自动 close（`wave.auto_closed_stale` 事件）后放行。
3. **清扫脚本 `scripts/tide-wave-sweep.mjs`**：一次性清掉现存僵尸波（dry-run 默认，
   --apply 才写），逐波点名卡状态作证据。
4. **并发兜底**：派发器撞 `already has an open wave` 时，重试一次（200ms 退避，
   覆盖僵尸波被自动关的时间窗）；仍失败则错误信息保留 open wave id 供人看。

## 判据（每条带负例）

1. 单测：①同 fleet 同 change 的 open+全终态卡僵尸波 → 自动关+成功开新波
   （wave.auto_closed_stale 事件）；②同 fleet 同 change 的 open+running 卡波 → 仍拒；
   ③同 fleet 不同 change → 各开各波不互斥（新用例，死锁形态的负例）。
2. 真数据：`node scripts/tide-wave-sweep.mjs` dry-run 报出现存僵尸波清单（应 ~86 个）；
   --apply 后 open 波只剩有活卡的；`tide-run-backlog` 连续两次并发派发不再撞锁。
3. 负例：running 卡的波绝不被清扫（互斥保护面不缩）。
