---
story: none
story_exempt_reason: "plan 卡 gate 不传播到 change 级读面（F22：批量 regate 后蓝图 TOTAL 不动）——机制面"
---
# Proposal: tide-blueprint-plan-card-gate-propagation

> **⛔ RETRACTED（2026-12-12 08:40）— 误诊，勿实施。**
> `gatesFromLedger({dbPath})` 实测已按 changeId 聚合分卡 gate（111 条，含 career=pass）。
> 立卡时的「readGates 读不到分卡」是误读（调用姿势错+样本只看了一条路径）。
> 真实欠账在故事侧 links/证据（F18 类），见 7e 的四条诊断。
> 保留本目录作反面记录：**局部证据≠整体结论**。

## Why（2026-12-12 08:33，批量 regate 后实测）

24 张卡批量 regate 全 PASS（pin 34），但 `tide blueprint board` 的 TOTAL 仍是 4/44。
真因：`scripts/tide-blueprint.mjs::readGates` 以 **change 级** `task.gate` 事件认 verdict
（`latest.get(changeId)`），而 plan 形态的 change（tasks.yaml 分卡）**根本没有 change 级卡**
——gate 事件挂在 `bl-<change>--<id>` 分卡上。于是：
- legacy change（一张卡，taskId == changeId 前缀）：蓝图可读；
- plan change（现在的标准形态）：蓝图永远读到「未判」→ story 永不 verified。

这是「plan 卡是唯一派发来源」改造（tide-task-plan-and-role-stages）的漏网下游：
写面切到 plan 卡，读面（蓝图）还在读旧形态。24 张卡的 pass 全部落账但蓝图看不见。

## What Changes

`readGates` 的 change→gate 归并改为**按 changeId 前缀聚合分卡 gate**：
- 对每个 change，取它**全部**分卡的最新 gate 事件（同 RANK 规则 pass>env_gated_pending>block>unknown，同 rank 取新）；
- 归并规则：全部分卡 pass（或 env_gated_pending）→ change verdict = pass（env_gated_pending 单列）；
  任一 block/fail → block；否则 unknown；
- legacy 卡路径逐字节不变（change 级卡仍是它的 gate）。

## 判据

- 在 pin 34 的真台账上重跑 `tide blueprint board`：dls/f21/sae/rpp/hlt/tz/rg 等已在 main 且卡全 pass
  的 change → 蓝图 story verified（以 career/facet-core 蓝图的 changes 链接为准）；
- dls 的 3.1 只有 verify 卡 pass、1.1 pass、2.1 pass → change pass；
- 有 block 卡（career 现态）→ change block（不得被 pass 卡洗绿）。
