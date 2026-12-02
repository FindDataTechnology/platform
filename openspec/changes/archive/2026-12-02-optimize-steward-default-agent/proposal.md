# Proposal

## Why

今天壹座能让用户建队（建队门卡 → 团队架构师 `fleet_draft`/`fleet_apply`）、能改人格、能发模板、能逛市场，但**这些都是一次性、要人主动触发、彼此不相连的动作**：

- 没有一个**常驻且记得你业务**的"谁"，按节奏盯着团队运行态，主动提出「该加岗 / 停岗 / 换岗 / 改节奏 / 升级模板 / 改人格」——现有三种迭代回路（`persona-self-evolution` / `agent-self-iteration` / `fleet-owner-iteration`）都是零件级，要人逐次唤起。
- 市场是纯货架（`supply-catalog` / `official-pack-showcase` / `pack-marketplace`），**没有任何"懂你缺口"的买手**把货与你实际缺的能力对上。

用户的原话是"优化默认 agent/agent 集群，让它持续帮客户进化出自己的团队、并从市场发掘需要的产品"。结论：把两半缝进**一个默认主理人**，它吃「业务档案 + 团队运行证据 + 市场货架」，产**带证据的提案**，人批后走**既有写路径**——不新建第二套写入或调度。

## What Changes

- 新增官方默认人格「团队主理人」（`team-steward`）：只持有**读工具 + 起草工具 + 提案工具**（`fleet_list`/`fleet_spec_read`/`fleet_turns_read`、业务档案读、`supply-catalog`/`facet_market_pack_read`、`fleet_draft`、`persona_amend`、`escalate`），**不持有** `fleet_apply`、pack 安装、发布、启停等写/发动作。
- 新增**周节奏后台扫**（复用既有调度车架，不新增调度器）：把团队异常/能力缺口/market 缺口匹配转成带证据的提案，投进既有决策车道（`escalate` 人批队列）。
- 新增**两轴提案**：轴一=团队进化（加/停/换岗、改节奏、升级模板版本、改人格，走题述三回路）；轴二=市场选货（按 `capability-layer` 缺口匹 `supply-catalog`，给"为什么是它"：缺口 + `whenToUse` + provenance）。
- 修改**默认解析**：启用主理人的部署把它设为解析默认人格（部署开关，未启用回落 `standard`，`standard` 行为不变）。
- 修改**首启分诊**：`team-building-first-run` 的「不确定」分支落到主理人。
- **不**新增推荐引擎、不新增提案通道、不改安装/实化/市场可见性语义、不做自评、不热改进行中会话。

## Capabilities

### New Capabilities
- `team-steward`: 默认常驻主理人的行为契约——载体与工具面边界（只提案不写）、跨会话业务档案、两轴提案（团队进化 / 市场选货）、周扫转提案、证据与去重、造/评分离纪律。

### Modified Capabilities
- `agent-preset-selection`: 新增"部署可把 `team-steward` 指定为解析默认人格，未指定回落 `standard`"的要求；选人面仍如实列出。
- `team-building-first-run`: 「不确定」分支的落点允许路由到 `team-steward`（未装时如实说明并给安装指引），不改既有团队/专家两条通道。

## Impact

- 新增：`team-steward` 官方 persona 种子与解析默认开关；周扫任务（复用既有 scheduled-task / 周报 sweep 车架）；两轴提案器（复用 `escalate` 与既有三回路）。
- 复用（不改语义）：`fleet_list`/`fleet_spec_read`/`fleet_turns_read`、`fleet_draft`、`persona_amend`、`escalate`、`supply-catalog`/`facet_market_pack_read`、`intent-onboarding` 的 profile、`capability-layer` 缺口模型。
- 受影响面：`agent-preset-selection` 默认解析、`team-building-first-run` 分诊、`agent-self-iteration` 周报 sweep 的消费者。
- 风险：货架投影若缺结构化能力标签，轴二 P1 只能粗匹配（关键词/`whenToUse`），精匹配需回头补标注（见 design 的 P3）。
