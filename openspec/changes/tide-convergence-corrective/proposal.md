---
story: none
story_exempt_reason: "纯工具/测试基建：convergence 续轮 corrective（F4）——机制面"
---

# Proposal: tide-convergence-corrective

## Why（F4）

doubao 首轮 opening_only（只说不做）今晚观测到 4 次（wrc 首条 lane、tpo2、mig61 两次中段停顿）。
promptFor 已加「首轮必须有产物」条款（4748d9291），但 convergence 的续轮没有把
「上一轮你只说了没做」的矫正 addendum 带进下一轮 prompt——acp-drive 有这个机制，
runner 内建 convergence 没有。

## What Changes

runner 的 convergence 续轮在 verdict=not_converged ∧ reason=opening_only_no_deliverable 时，
下一轮 prompt 前置 corrective 段（点名上一轮无产物 + 给出本轮最小产物要求）。

## 判据

- 单测：convergence 第二轮 prompt 包含 corrective 段（reason 驱动）
- 真跑：一次人为 opening_only 的 fixture 会话在第二轮产出交付
