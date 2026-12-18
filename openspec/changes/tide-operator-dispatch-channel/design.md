# Design

## Context

见 proposal.md - Why。今天所有集群事故（cheap-8 磁盘压力、alpine 被 GC 剪、IdP 502、facet 驱逐）都是协调者手工处置：没有岗位约束、没有 playbook 复用、没有结构化证据。运维岗 persona 早已写好在市场包里，但派发器不认它。

## Goals / Non-Goals

**Goals:**
- `--role operator` 能派、能领、能判、能留证据。
- playbook 可复用：下一次同类故障，岗位照单执行，而不是每次重新推理。

**Non-Goals:**
- 不做自动化修复机器人（运维岗仍是「按 playbook 执行 + 判断」，不是无人值守的自动化）。
- 不改既有 implement/review/verify 语义。

## Decisions

- **新增 kind `operate` 而不是复用 implement**：两者的交付物根本不同（文件 vs 证据+结论），共用 kind 会让 gate 的判据二义。代价是 gate / ledger / 探针各加一处枚举。
- **deliverable: "none" + 强制证据文件**：判词即交付（同 review/verify 卡），但运维卡必须留 `notes/op-<ts>.md`——因为运维的价值在于「下次能复核当时做了什么」，只留一句结论等于没做。
- **破坏性动作先落计划**：证据文件先写计划段再写执行段，是唯一可机检的「审慎」判据（检查计划段存在且在执行段之前）。
- **playbook 放 pack skills 而不是仓库 docs**：岗位能力属 facet 市场包（12-17 用户裁决），随包版本走；仓库 docs 只留指向。

## Risks / Trade-offs

- [kind 枚举扩散] → 在 `TASK_LEDGER_KINDS` / gate / 探针三处同步加，并加单测钉住「四处一致」。
- [playbook 过期] → playbook 里每类故障带「最近一次实测日期」，过期由 reader 侧巡检（后续 change）。
- [破坏性动作误执行] → 计划段判据只能证明「写了计划」，不能证明「计划被批准」；本 change 不解决审批，只保证可复核。

## Migration Plan

1. 加 `operator` 到 `ROLE_AGENTS` + `kind: operate` 到白名单。
2. 给 `tide-operator` 补 playbook skills，重铸包并发布。
3. 探针认识 operator 的 byRole。
4. 回滚：把 `operator` 从 `ROLE_AGENTS` 移除即可（旧卡不受影响）。
