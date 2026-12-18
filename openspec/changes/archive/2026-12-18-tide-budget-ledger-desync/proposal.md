---
story: none
story_exempt_reason: "机制面：tide 预算会话与台账状态失同步（tide-session-budget-reap 归档后的第 4 形态）"
---

# Proposal: tide-budget-ledger-desync

## Why（2026-12-17 21:0x 实测）

6 张 `running` 卡里 3 张（platform-single-node-unpin--1.2 / flotilla-multi-device-session-layer /
knowledge-standalone-deploy--2.1）**没有任何 open 的 session_budget 行**（各自的 history 全是
closed）。而 budget live 计数只剩 3——两个账本各说各话：

- 后果 1：live 少算 → 并发闸放行超过真实负载；
- 后果 2：这几张卡的会话若还在跑，reap/超时/心跳全部无行可依，异常退出后无人回收；
- 与 reap 的关系：reap 修的是「有行但任务已终态」；这里相反——**任务在 running 而行为 closed**，
  reap 无行可关（旧 change 的判据域没有覆盖这个方向）。

## What Changes

1. 找根因：谁在「卡转 running 后」关闭了它的 session（collector finish / segment worker 退出 /
   resume 路径重建 session 但没重新 admit？）——用事件时序对拍 ledger 的 task.transition 与
   session_budget 的 opened/closed 时刻；
2. 读侧自成立：`sessionBudgetStatus` 的 live 口径补一条**反向对账**——running 卡无 open session
   时按卡计 live（具名事件 `budget_row_missing`，不静默）；
3. 写侧兜底：卡转 running 的路径（startTask 成功后）确保恰有一条 open session（缺则补 admit）。

## 判据（真数据变红）

- 负例自证：构造「running 卡无 session」→ live 仍计入且落 `budget_row_missing` 事件；
- 正例：正常路径不重复计数（running 卡已有 open session 时不加）；
- 回归：reap 的四种既有形态不变。
