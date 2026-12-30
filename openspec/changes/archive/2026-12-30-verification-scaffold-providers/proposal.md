---
stories: [us-vs-provider-contract]
domain: facet
---

# Proposal：五类 provider 固定接口与未实现等级

## 背景

记忆、权限、校验、本体、范式执行全部按 provider 插件化：接口固定、实现可换。未实现的等级必须显式 undetermined，绝不 fail-open——这是「AI 是概率引擎」时唯一能守住的底线。

## 范围

- `lib/verification-providers/index.js`：`register/get/list` 注册表（重复 id 需 `replace:true`）
- 五类 provider 与内置实现：`memory`(`local-json`)、`rbac`(`allow-all`)、`verifier`(`l0-numeric`)、`ontology`(`static-map`)、`paradigm-runner`(`passthrough`)
- `scripts/probe-verification-providers.mjs`：两条场景探针（含 L2 未实现、重复注册两个反例）

跨 change 契约（字段名/枚举/错误码/文件归属）见 `docs/verification/contracts.md` D1–D8；本 change 只实现其中属于 `us-vs-provider-contract` 的部分，不改其他 change 的文件与共享契约。

## 不在本 change 范围

- 不接线上注册表与外部仿真引擎，不做图形化可见面。
- 不改 `docs/verification/contracts.md`；契约要变必须先抬版本并在 spec delta 里显式记录。

## Stories

- `us-vs-provider-contract`

## 验收目标

两条 Given/When/Then 由 `acceptance.yaml` 以 `command-succeeds` 声明，探针 `node scripts/probe-*.mjs --story us-vs-provider-contract --scenario <acc>` 输出 `pass <story>.<scenario>`；每条场景含反例（五类 provider 固定接口与未实现等级 的失败路径），happy path 单跑不构成验收。
