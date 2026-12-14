---
stories: [us-tide-budget-and-whitelist]
---

## Stories

- us-tide-budget-and-whitelist — 串行 lane 的排队卡不得虚占 live 槽

# Proposal: tide-budget-slot-discipline

## Why

2026-12-13 两次实测（b7 定位、我复核）：「批量预 admit → 串行派发」让**排队中的卡
占着 live 槽**。21:00 实测 11 个 open 会话 vs 7 张 running 卡——4 个槽被还没开跑的
卡虚占（`bl-add-domain-blueprints-lex` 的 1.3/1.4 已 admit 但排在 1.2 后面等），
free=0 把 26 张 offered 卡挡在门外。

b7 的第一版补丁（预 admit 后 closeSession、真派发再 admit）方向对，但有两个缺陷
（我 20:35 审出，他 20:40 回退）：
1. `openedInWindow` / `openedForHarness` 按 session_budget **行**计；预 admit 落
   一行、关闭不删、真派发再落一行 = 同一张卡烧两个新会话配额。60/h 与 doubao
   30/h 的窗口下，15 张卡就把窗口打满——比原问题更糟。
2. 预检与真派发两处都写 `refusedThisRun` + refusal 行，同一张卡会出现两条独立
   refusal，读面失真。

## What Changes

1. `scripts/tide-run-backlog.mjs` 的派发循环改为「**预检只读 + 派发时一次 admit**」：
   - 预检用 `sessionBudgetStatus()` 读数 + 本 run 已 admitted 集合**推算**「还能不
     能拿到槽」，不落 `session_budget` 行、不写 refusal；
   - 真派发那一刻调用一次 `admitSession`（保留窗口拒绝、children 帽与每 harness
     帽的语义），refusal 仍只由这一处写。
2. 不变量（本 change 的核心判据）：**任一时刻 open 会话数 = running 卡数 + 本 run
   内已 admit 未 settle 的卡数**；排队（offered 未开始）的卡不占槽。
3. 边界测试：`scripts/test-budget-slot-discipline.mjs` —— 正例（3 卡串行、只有 1
   个 open）、负例（把预检改成写行 → 计数翻倍 → 红）、窗口语义保留（第 31 张
   doubao 卡按 `max-new-per-hour-for-harness` 拒绝，且只记一条 refusal）。

## 风险与边界

- 改动面在派发循环内部，但 b7 实测它打破了两个集成测试的 fixture（steward claim
  与 per-card pack 依赖 batch admit 的行序）——所以本 change 必须连同这两处
  fixture 一起改，且验收里点名它们。
- 不改变 `admitSession` 本身（wave-ledger 的行语义保持）；只在调用方做纪律。
