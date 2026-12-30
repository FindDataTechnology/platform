---
stories: [us-vs-sample-real-engine]
domain: facet
---

# Proposal：真引擎样板（继承行业既有校验工具）

## 背景

前三个样板都是「壳内自洽」：判定语义对，但没有一个真实的外部校验器在跑。这留下两个没被证伪的假设：

1. 校验侧真的能接线到行业既有工具，而不是每接一个方向都要自建引擎（INV-8）；
2. 引擎不在的机器上，我们会不会悄悄把「没验过」当成「验过」。

本 change 一次接入两个真引擎，覆盖两个方向，把这两个假设都拿实测打掉：SPICE（硬件）与 Lean 4 内核（科研）。

## 范围

- `samples/verification/hardware-rc-filter/`：ngspice 跑 `.cir`，读数折三态
- `samples/verification/research-lean-proof/`：Lean 4 内核检查命题 + 公理闭包复核
- `scripts/probe-verification-sample-spice.mjs`、`scripts/probe-verification-sample-lean.mjs`：含 `--allow-env-gated` / `--require-engine` 两种跨机口径

跨 change 契约见 `docs/verification/contracts.md`；本 change 不改共享契约。

## 不在本 change 范围

- 不自建物理引擎、不自建证明搜索；只做「接线 + 复核」。
- 不覆盖统计复算类科研结论（那是另一条 metric 形态，后续 change）。

## Stories

- `us-vs-sample-real-engine`

## 验收目标

两条场景由 `acceptance.yaml` 以 `command-succeeds` 声明。有引擎的机器（Windows admin：ngspice 47 + Lean 4.37.1）跑全量断言；
无引擎的机器（macOS 本机）只允许输出显式 `env_gated`，绝不输出 `pass`。
