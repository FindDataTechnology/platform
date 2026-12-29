---
stories: [us-vs-ability-manifest]
domain: facet
---

# Proposal：ability manifest 六槽与绑定降级

## 背景

ability 必须「可描述、不可实现」：manifest 只声明要求与契约，平台件通过 provider 绑定。绑不上就降级并标记，不整体阻断——否则用户件会因为平台换实现而整批失效。

## 范围

- `lib/ability-manifest.js`：`validate` 六槽必填 + 实现字段硬拒绝；`resolve` 绑定缺失降级
- `schemas/ability-manifest.schema.json`：`ability-manifest/1` JSON Schema，实现字段显式 `false`
- `scripts/probe-ability-manifest.mjs`：两条场景探针（含实现字段、缺槽、缺绑定三个反例）
- `docs/verification/ability-manifest.md`：六槽含义与降级语义

跨 change 契约（字段名/枚举/错误码/文件归属）见 `docs/verification/contracts.md` D1–D8；本 change 只实现其中属于 `us-vs-ability-manifest` 的部分，不改其他 change 的文件与共享契约。

## 不在本 change 范围

- 不接线上注册表与外部仿真引擎，不做图形化可见面。
- 不改 `docs/verification/contracts.md`；契约要变必须先抬版本并在 spec delta 里显式记录。

## Stories

- `us-vs-ability-manifest`

## 验收目标

两条 Given/When/Then 由 `acceptance.yaml` 以 `command-succeeds` 声明，探针 `node scripts/probe-*.mjs --story us-vs-ability-manifest --scenario <acc>` 输出 `pass <story>.<scenario>`；每条场景含反例（ability manifest 六槽与绑定降级 的失败路径），happy path 单跑不构成验收。
