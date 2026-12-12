---
story: none
story_exempt_reason: "日志语义修复（派发摘要把卡数当 change 数报）——机制面"
---
# Proposal: fix-dispatch-log-semantics

## Why（快照 30 unit shard 5 红，本机可复现）

msl 剩余卡的「legacy 三卡占位」（da0ea3438 引入）后，legacy change 会扇出成
implement/review/verify 三张卡；`scripts/tide-run-backlog.mjs:1431`
`dispatching ${built.length} change(s)` 里的 `built` 已是**卡**数组，报数字段
仍写 "change(s)"——一条 change 报成 3。测试
`test/tide-budget-enforcement.test.mjs` 断言 `/dispatching 2 change\(s\)/` 与实际
`dispatching 6 change(s)` 冲突。

这是日志语义错位（名字说 change、内容是 card），按判据域纪律修实现侧，
不改测试正则迁就。

## What Changes

一行修复：`new Set(built.map(b => b.change)).size` 作为 change 数。
测试正则 `/dispatching 2 change\(s\)/` 保持不动，语义恢复后自然绿。

## 判据

- `node --test test/tide-budget-enforcement.test.mjs` 3/3 绿
- 实跑 dispatch 摘要行报 change 数（legacy 多卡 change 报 1）
