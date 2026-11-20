# Tasks: add-ciyuan-provider-surface-contract

> 本 change 只落契约（spec delta），不改代码、不动 fork 仓、不改既有 `ciyuan-*` 契约。
> 双账纪律：第 3 节的承接项各自在 fork 仓独立 change 内完成并勾选，禁止在本单里代勾。

## 1. 契约自身（本单内完成）

- [ ] 1.1 `specs/ciyuan-provider-surface/spec.md`：五条 Requirement（准入/服务二分、换上游透明、
  失败三分法、能力面「不知道≠没有」、计费口径与上游无关），每条带 Scenario——验证：
  `openspec validate add-ciyuan-provider-surface-contract --strict` exit=0
- [ ] 1.2 `proposal.md`：Why（四条既有契约共同缺的维度 + 2026-11 需求变化）、What Changes、
  Capabilities、Impact——验证：四节齐备
- [ ] 1.3 `design.md`：D1–D5 + 风险 + 零运行时变更声明——验证：每条决策含被否备选与理由

## 2. 与生产者侧的一致性（跨仓）

- [ ] 2.1 对照基线登记：fork 仓四个 change 为本契约的生产者侧——`merge-upstream-v0-2-21`
  （换基线）、`ciyuan-lane-upstream-registry`（车道注册表）、`ciyuan-model-family-registry`
  （模型族配置化）、`ciyuan-seam-check`（缝点闸）。验证：本文件与 proposal 均引用这四个 change 名
- [ ] 2.2 实机核对：`ciyuan-model-family-registry` 上产后，用真实请求验证「新族放行但上游不支持」时
  响应归属符合本契约失败三分法——验证：三类失败各取一次真实响应，状态码/错误类型与本文一致；
  差异项须修订本文或 fork spec（另立修订 change）
- [ ] 2.3 实机核对：`ciyuan-lane-upstream-registry` 上产后，验证「新增平台账号为空」与「平台未登记」
  在能力面上的表示符合本文「不知道≠没有」——验证：能力快照返回值的 null 与 false 各自可复现

## 3. 承接实施（不在本 change；fork 仓各自独立立单）

- [ ] 3.1 `merge-upstream-v0-2-21`：先换基线（本契约的实现前置）。
  验证：该 change 归档且生产镜像指向合并提交之后的快照
- [ ] 3.2 `ciyuan-lane-upstream-registry`：车道平台从注册表派生。
  验证：零适配器代码新增一个车道平台，车道真出结果
- [ ] 3.3 `ciyuan-model-family-registry`：图片/embedding 模型族配置化。
  验证：登记一个新图片族后请求穿过准入触达上游
- [ ] 3.4 `ciyuan-seam-check`：缝点闸 + 窗口触发 + 归档前置。
  验证：改一个白名单外上游文件时 CI 红

## 4. 消费方接入（不在本 change；各自独立立单）

- [ ] 4.1 各线接入时以「准入通过 ≠ 可用」为判据做降级（与 `ciyuan-capability-endpoint` 的降级
  义务互补）——验证：四条线各一次「渠道无账号」场景下不报错、不静默失败
- [ ] 4.2 可选：双仓一致性审计只读门（与 `add-ciyuan-capability-contract` 3.1 同源，不重复实现）——
  验证：能对两侧 spec 做「同一字段表述是否可同时为真」的检查并点名漂移项

## 归档豁免

归档豁免：2026-11-21 §1 契约已完成（五条 requirement + 10 个 Scenario，validate --strict 通过）；§2–§4 跨 fork 仓承接项不在本单，且原引用的 merge-upstream-v0-2-21 / ciyuan-*-registry / ciyuan-seam-check 在 sub2api 仓不存在（实为 v0-2-23 线），承接项以 fork 仓实际 change 为准
