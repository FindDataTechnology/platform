---
story: none
story_exempt_reason: "skill 套件（人机协同面），产品故事由 tide-dashboard 与各域蓝图承接"
---

# Proposal: tide-skill-suite — 岗位对话 / 全流程管控 / 调研与蓝图管理

> 用户 2026-12-14 原话：「tide 的 skill 我觉得需要很大的调整……现在没有一个机制能够直接
> 和特定的岗位对话，也没有全流程管控的 skill，比如 openspec 就有，我们居然没有，我们
> 甚至最重要的 explores 都没有——调研和生成蓝图和管理蓝图的 skills，类似 openspec 的
> explore」。

## Why（缺口盘点，2026-12-14 实测）

现有 `tide-guide` pack 的 7 个 skill（onboard/dispatch/status/ask/merge/pack-change/
harness-usage）全是**运维动词**，三个结构性空缺：

1. **无岗位对话面**：`tide-ask` 只能对跑过的 taskId resume，没有「选一个岗位
   （implementer/proposer/…），开一个带该岗位 persona+工具面的会话，聊需求/澄清/
   下约束」的入口。用户在 Claude Code 里想问「实施岗你觉得这个拆法合理吗」时无路可走。
2. **无全流程管控**：从需求到上产（调研→蓝图→change→dispatch→验收→merge→归档）
   没有任何一个 skill 贯穿；每一步只有碎片动词，跨步编排全靠会话智力（用户点名的
   「不像 openspec 有 propose→apply→archive 的完整流程面」）。
3. **无 explore（调研+蓝图管理）**：蓝图只有 CLI 读面（`tide blueprint list/show/
   board/audit`），没有人在环的对话式调研与蓝图共创 skill；proposer 的 sweep 是
   自动产线，但**人和 AI 一起想清楚一个领域该调研什么、蓝图该怎么写**的面完全缺失。
   蓝图 yaml 修改目前只能手改。

## What（三个 skill，共享底层动作）

### S1 `tide-role` — 与特定岗位对话

- 动词：`tide role list`（岗位表：角色/当前 harness+model/可用工具面）/
  `tide role open <role> [--change <id>]`（开带岗位 persona 的常驻会话；
  `--change` 时自动注入该 change 的 tasks.yaml/gate 状态作为上下文）/
  `tide role chat <role> "…"`（对最近会话续聊）。
- 底层复用：facet chat（ACP 会话）+ role-prefs（岗位 harness/model）+ pack agents
  persona；实现以接线为主，`--resume` 语义沿用 tide-ask 的既有实现。
- 会话落台账（`role_sessions` 表：role/change/sessionId/turns），看板可见。

### S2 `tide-flow` — 全流程管控（贯穿 skill）

- 一个 skill 编排七步：需求澄清 → 调研（调 tide-explore）→ 蓝图落盘 → change 提案
  （openspec-propose）→ dispatch → 验收/合并 → 归档对账。每步调既有动词，**关键
  节点必须人在环拍板**（蓝图定稿、提案范围、合并放行），其余自动。
- 状态机落在 change 的 notes 里（flow state file），中断可续。

### S3 `tide-explore` — 调研与蓝图管理（对标 openspec-explore）

- **stance 型 skill**（同 openspec-explore）：探索态、不实现、写蓝图 draft 前必须
  用户逐次确认。
- 能力：领域调研（读台账/数据源/已有 change 与蓝图做事实核对，网络调研走既有
  web-access 纪律）→ 蓝图共创（对话式把「该领域要什么能力/怎么验收」聊清）→
  落盘 `product-blueprints/<domain>.yaml`（扩展现有 schema，proposer 无需改动即可
  消费）→ 改蓝图（对既有 yaml 的增删改走同一 skill，diff 给人看）。
- 与 proposer 的关系：explore 产蓝图 → proposer 的 sweep/proactive 轮自动消费补全。

## 验收判据

- S1：`tide role open proposer` 开出的会话能复述岗位 persona 与当前 change 上下文
  （负例：会话起来但没 persona / 没上下文 = fail）。
- S2：一次真实需求（如「给 wire 加一个 X」）从澄清到 change 落盘全程走 tide-flow，
  中途中断后从 flow state 续跑不丢步。
- S3：对一个空领域（如 video-creation）做一轮 explore，产出合法 yaml 通过
  `tide blueprint audit`；负例：蓝图条目无 acceptance 判据或判据不可触发 = fail
  （criterion-must-fire-on-real-data）。

## 不做

- 不做 web 端表单式蓝图编辑器（yaml + skill 对话面够用）。
- 不做岗位会话的多轮转派（role 会话里再开另一个 role 会话）。
