---
stories: [us-steward-duty-capability]
---

# Proposal: steward-team-duty — 主理人团队以岗位能力承接定时值守

## Why

用户 2026-12-23 明确：值守应该是一种能力，不是新增一个「值守官」岗位；不同岗位只要具备相应能力都可以参与值守。主理人团队现有五岗必须保持岗位级被动（无 cadence），同时需要一套可解析、可验证的职责承接机制：团队对值守结果负责，具体执行按能力选岗，不能把定时职责挂到某一个岗位的私人 cadence 上，也不能让无合规能力的岗位硬接。

## What Changes

1. **岗位能力画像**：`packs/facet-steward-team/manifest.json` 与官方种子同步给岗位 `serving.card.skills` 声明值守能力：
   - planner：`watch.observe` + `watch.report`（日常值守主值）
   - strategist：`watch.observe` + `watch.report` + `watch.diagnose`（副值与异常诊断）
   - steward：`watch.escalate`（升级/拍板，不做日常轮值）
   - scribe：`watch.record`（记录归档，不独立巡检）
   - scout：首版不授予值守能力
   - 首版不开放 `watch.act`（写操作另立 change 做白名单与审计）
2. **共享值守 runbook skill**：pack 新增 `steward-duty` 技能，明确只读边界、unknown 不算健康、证据必须来自真实命令、写操作升级给主理人以及结构化输出 JSON。
3. **能力解析器**：新增纯函数模块 `lib/steward-team-duty.js`，duty 只声明 `requires` 能力与 `prefer` 顺序；解析器从 manifest 选合规岗位，偏好岗不可用时降级到下一个合规岗位，无合规岗位时如实返回 `NO_ELIGIBLE_ROLE`，绝不回落到默认岗位。
4. **首版 duty 定义**：`tide-watch`（observe+report）与 `tide-diagnose`（diagnose），升级方固定要求 `watch.escalate`。
5. **ACP 验证脚本**：新增手动验证脚本，用真实 `facet chat --harness doubao --pack ... --agent <resolved-role>` 验证 pack 技能/persona 注入与结构化输出契约；不进入单测门禁。

## 判据（负例自证）

- manifest 与 seed 的角色能力矩阵一致，五岗不变，scout 无值守能力，无人持有 `watch.act`。
- planner 不可用时 `tide-watch` 解析到 strategist；planner+strategist 均不可用时返回 `NO_ELIGIBLE_ROLE`；
  strategist 不可用时 `tide-diagnose` 返回 `NO_ELIGIBLE_ROLE`（planner 无 diagnose 能力）。
- prompt 携带 runbook、输入与 JSON 输出契约；解析不修改 manifest。

## 不做

- 不新增第六个「值守官」岗位，不给五岗挂 cadence，不改「实化后全队暂停、用户点燃才动」。
- 不改 `facet-work-runtime` 的 work card 执行器（pack+role session executor 与 duty tick 接入另立 change，待 `facet-work-runtime` 上架后接线）。
- 不开放 `watch.act`，不做自动修复。
