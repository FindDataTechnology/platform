---
stories: [us-vs-sample-second-domain]
domain: facet
---

# Proposal：第二个领域样板（游戏逐 tick 回放）

## 背景

同一套脚手架要能换领域不改结构。首案（风扇）证明数值区间可判；本 change 用游戏方向证明「换领域只换指标契约与证据形态」，判定语义（三态、最坏情况、undetermined 不等于 pass）保持不变。

## 范围

- `samples/verification/game-tick-replay/`：manifest / metrics / run-a.json / run-b.json / 自包含 check.mjs / README
- `scripts/probe-verification-sample-game.mjs`：两条场景探针（含首个分歧、缺哈希两个反例）
- 复用既存 `scripts/ability-init.mjs`（模板目录即插即用，无需改代码）

跨 change 契约（字段名/枚举/错误码/文件归属）见 `docs/verification/contracts.md` D1–D8；本 change 不改共享契约，也不改其他 change 的文件。

## 不在本 change 范围

- 不接任何具体游戏引擎：样板只吃「逐 tick 状态哈希」这一通用证据形态。
- 不判规则设计是否正确：只判回放是否一致（边界写在样板 README）。

## Stories

- `us-vs-sample-second-domain`

## 验收目标

两条 Given/When/Then 由 `acceptance.yaml` 以 `command-succeeds` 声明，探针输出 `pass <story>.`；每条场景含反例，happy path 单跑不构成验收。
