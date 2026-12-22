---
stories: [us-tide-verify-evidence-not-verdict]
---

# Proposal: tide-regate-block-transition

## Stories

- us-tide-verify-evidence-not-verdict


## Why（2026-12-14 05:25 实测）

**19 张 ready 卡的最近 gate 判词是 block（byRole=verifier），但它们不是 blocked。**
后果：rework 轮只收 `status=blocked` 的判官卡——这 19 张永远进不了 rework，
每次 regate 复判同一个 block，判词越写越多、状态一步不动（实测单卡 9x block）。

代码根因：`tide-regate`（scripts/tide-regate.mjs:286）直接 `recordTaskEvent(taskId,
"task.gate", ...)`，**不经 `completeTask` 的状态机**——而 ready→blocked 的转换只在
`completeTask` 里（lib/wave-ledger.js:2712 verdict fail → blocked）。regate 的
block 判词因此只是「一条事件」，不是「一次状态转换」。runner 侧不受影响（它走
completeTask），所以这缺口只在 regate 审判面上。

19 张样本（05:25，全部 verifier block，龄期 85-97min）：
must-fire-structural、budget-aware-ordering--merge、add-tide-norm-injection--1.2、
platform-data-migration-cheap5--1.1/--2.1、add-wave-close-liveness--review、
add-collector-repo-gates--1.1/--2.1/--merge、tide-portable-onboarding--5.1、
add-facet-pack-dashboard-ia、add-acp-turn-watchdog、tide-board-per-operator--1.1、
fix-ci-ci-20261213、add-judge-batching--merge、add-domain-blueprints-lex--review-verify、
edge-entry-multi-live、add-progress-digest--1.2、tide-ci-ancestry-resolve--1.1

（其中 legacy 整 change 卡的处置归 tide-legacy-card-supersede；本 change 管
分卡形态的通用转换。）

## What Changes

1. **regate 判 block 后走状态机**：`tide-regate` 在写事件后调用与 completeTask
   同源的转换（ready→blocked + `task.gate_settled(verdict=fail)`），保持
   byRole 来源标注。unknown 维持 stay-ready（既有语义）。
2. **幂等**：已是 blocked 的卡再 regate block 不重复转换（事件照写，供 streak 计数）。
3. **不抢 merge 卡**：`--merge` 卡的 block 语义是准入摘要（admission gate），转
   blocked 会让 steward 与 rework 抢——merge 卡的转换保持现状（steward 面自己处理）。

## 判据

- 正例：regate 一张 ready 卡判 block → 状态变 blocked + gate_settled 事件。
- 负例：unknown 判词 → 仍 ready。
- 负例：merge 卡 regate block → 状态不变（steward 面）。
- 存量：19 张（除 merge 与 legacy）在 inspect heal 后全部进 blocked 或已处置。
