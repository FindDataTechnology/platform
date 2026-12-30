---
stories: [us-vs-label-signature]
domain: facet
---

# Proposal：标签签名与 weakest 组合

## 背景

分发的正确形态是「不受约束、只受标注」：谁都能发件到 Market/GitHub/zip，但标签必须签名可验；未验件能进组合，组合必须打 weakest。不做许可制，也不做静默拒绝。

## 范围

- `lib/ability-label.js`：`signLabel`/`verifyLabel`（ed25519）、`combineLabels`、`checkQuartet`
- `scripts/ability-label-sign.mjs`：生成/校验标签 CLI
- `samples/verification/keys/`：test-only 密钥对与说明
- `scripts/probe-ability-label.mjs`：两条场景探针（含篡改、四件套缺失、weakest 三个反例）

跨 change 契约（字段名/枚举/错误码/文件归属）见 `docs/verification/contracts.md` D1–D8；本 change 只实现其中属于 `us-vs-label-signature` 的部分，不改其他 change 的文件与共享契约。

## 不在本 change 范围

- 不接线上注册表与外部仿真引擎，不做图形化可见面。
- 不改 `docs/verification/contracts.md`；契约要变必须先抬版本并在 spec delta 里显式记录。

## Stories

- `us-vs-label-signature`

## 验收目标

两条 Given/When/Then 由 `acceptance.yaml` 以 `command-succeeds` 声明，探针 `node scripts/probe-*.mjs --story us-vs-label-signature --scenario <acc>` 输出 `pass <story>.<scenario>`；每条场景含反例（标签签名与 weakest 组合 的失败路径），happy path 单跑不构成验收。
