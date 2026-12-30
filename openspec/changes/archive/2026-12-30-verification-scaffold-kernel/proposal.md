---
stories: [us-vs-kernel-tri-state]
domain: facet
---

# Proposal：判定核三态与最弱环组合

## 背景

判定核是整套验证脚手架的唯一公共依赖：三态不立，后面的 manifest/provider/标签/扫描/样板都会各自发明「怎么算通过」。本 change 只做纯确定性内核，不接 IO、不接引擎。

## 范围

- `lib/verification-kernel.js`：`evaluate(claim,{maxLevel})` 三态短路判定 + `combine(verdicts)` 最弱环组合 + `VERDICT_REASONS` 封闭枚举
- `scripts/probe-verification-kernel.mjs`：两条场景探针（含缺证据、等级不足、跨越边界三个反例）
- `docs/verification/kernel.md`：判定顺序与 reason 枚举的对外说明

跨 change 契约（字段名/枚举/错误码/文件归属）见 `docs/verification/contracts.md` D1–D8；本 change 只实现其中属于 `us-vs-kernel-tri-state` 的部分，不改其他 change 的文件与共享契约。

## 不在本 change 范围

- 不接线上注册表与外部仿真引擎，不做图形化可见面。
- 不改 `docs/verification/contracts.md`；契约要变必须先抬版本并在 spec delta 里显式记录。

## Stories

- `us-vs-kernel-tri-state`

## 验收目标

两条 Given/When/Then 由 `acceptance.yaml` 以 `command-succeeds` 声明，探针 `node scripts/probe-*.mjs --story us-vs-kernel-tri-state --scenario <acc>` 输出 `pass <story>.<scenario>`；每条场景含反例（判定核三态与最弱环组合 的失败路径），happy path 单跑不构成验收。
