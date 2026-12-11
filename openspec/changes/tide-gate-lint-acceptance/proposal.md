---
story: none
story_exempt_reason: "实施岗交付闸补 lint 判据（快照 32 red 的直接对策）——机制面"
---
# Proposal: tide-gate-lint-acceptance

## Why（2026-12-12 快照 32，b7 定性）

rg 交付（mig61-task-flow-reassign）在 `scripts/test-task-flow-reassign.mjs:46` 带进
`noAssignInExpressions` lint error，快照 32 的 lint job 因此红。此前 mte 的同一形态
（test-task-engine.mjs）已被单独修过——「同病修一漏一」今晚第二例。

根因：实施卡的 acceptance 只判单测/契约，**lint 不是任何卡的判据**；lint 债要等到
快照 CI 才被发现，而那时修复成本已放大（一轮快照 + 一轮 CI）。

## What Changes

runner 在卡 settle 前对**本卡改动的文件**跑一次 `npx biome lint <files>`（脚本仓）
或仓内等价 lint 入口；error 级结果并入 gate 的 acceptance 证据（新 check id: `lint`），
fail 则卡不得 ready。没有 biome 的仓（python 等）走 no-op 并在 evidence 里记
`not_applicable`，绝不静默 pass。

## 判据

- 人为在交付里带一个 lint error → 卡 settle 为 blocked 且 evidence 点名文件:行。
- 干净交付 → 卡照常 ready，evidence 里 lint: pass（真跑输出片段）。
- python 仓（fd-recruitment-mcp）→ lint: not_applicable，不拦。
