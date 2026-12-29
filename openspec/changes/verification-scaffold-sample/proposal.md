---
stories: [us-vs-sample-fan]
domain: facet
---

# Proposal：零配置样板与首案（长尾轴流风扇）

## 背景

用户十分钟内要看到「可校验的工作面」长什么样。样板必须能被单独拷走，因此自检内联判定语义而不依赖内核；同时自检必须对有区分力：越界 fail、缺证据 undetermined。

## 范围

- `samples/verification/fan-axial/`：manifest / metrics / sample.csv / 自包含 check.mjs / README
- `scripts/ability-init.mjs`：`--template fan-axial --out <dir> --self-check`
- `scripts/probe-verification-sample.mjs`：两条场景探针（含越界、缺证据两个反例）

跨 change 契约（字段名/枚举/错误码/文件归属）见 `docs/verification/contracts.md` D1–D8；本 change 只实现其中属于 `us-vs-sample-fan` 的部分，不改其他 change 的文件与共享契约。

## 不在本 change 范围

- 不接线上注册表与外部仿真引擎，不做图形化可见面。
- 不改 `docs/verification/contracts.md`；契约要变必须先抬版本并在 spec delta 里显式记录。

## Stories

- `us-vs-sample-fan`

## 验收目标

两条 Given/When/Then 由 `acceptance.yaml` 以 `command-succeeds` 声明，探针 `node scripts/probe-*.mjs --story us-vs-sample-fan --scenario <acc>` 输出 `pass <story>.<scenario>`；每条场景含反例（零配置样板与首案（长尾轴流风扇） 的失败路径），happy path 单跑不构成验收。
