---
stories: [us-vs-domain-scan]
domain: facet
---

# Proposal：领域四问扫描与两个死法

## 背景

进入一个领域前必须先回答四问：有没有可执行校验器、覆盖到哪、单次成本、目标能否降成可测指标。两个死法要提前判死：校验器拿不到（分层标注）、目标不可测（要求签指标契约），不静默降级。

## 范围

- `lib/verification-scan.js`：`scan(domainSpec)` 输出 `verification-scan/1`
- `scripts/verification-scan.mjs`：读取 spec 文件输出扫描结论
- `scripts/probe-verification-scan.mjs`：两条场景探针（含不可测目标、缺成本两个反例）

跨 change 契约（字段名/枚举/错误码/文件归属）见 `docs/verification/contracts.md` D1–D8；本 change 只实现其中属于 `us-vs-domain-scan` 的部分，不改其他 change 的文件与共享契约。

## 不在本 change 范围

- 不接线上注册表与外部仿真引擎，不做图形化可见面。
- 不改 `docs/verification/contracts.md`；契约要变必须先抬版本并在 spec delta 里显式记录。

## Stories

- `us-vs-domain-scan`

## 验收目标

两条 Given/When/Then 由 `acceptance.yaml` 以 `command-succeeds` 声明，探针 `node scripts/probe-*.mjs --story us-vs-domain-scan --scenario <acc>` 输出 `pass <story>.<scenario>`；每条场景含反例（领域四问扫描与两个死法 的失败路径），happy path 单跑不构成验收。
