# Design

## Context

See proposal.md — Why. Constraints that shape the approach:

- **一次只承载一个人格**：dsh 会话由单一 agent preset 组成，运行时不同时挂着多个人格；"换人"= 下一个空会话重组，进行中不热改（`agent-preset-selection`）。
- **造/评分离已立法**：`fleet-meta-line` / `internal-meta-teams` 禁止同一支舰队同为建造者与评测者，优化者只持提案不持被评对象写工具。
- **提议≠生效已跑通**：`persona-self-evolution`（候选→A/B 盲评→人批→按对象分流物化）与 `agent-self-iteration`（周报 sweep→提案→人批）是现成纪律，本设计复用，不发明新门。
- **既有边与写路径**：`fleet_draft`→`fleet_apply`、`escalate` 决策车道、pack 安装、fork；共同点是 **apply 级写都在人批后由既有 UI 路径触发**。
- **既有调度**：`agent-self-iteration` 已有"周报 sweep"车架与每人日预算门，可挂载周扫，不新建调度器。
- **既有 profile**：`intent-onboarding` 首启问卷已落用户角色/待办 profile，可作业务档案底座。

## Goals / Non-Goals

**Goals:**
- 让"默认跟谁说话"是一个会持续盯业务、盯团队、盯市场并**主动提案**的主理人。
- 提案复用既有三回路与 `escalate` 队列，零新写路径、零新调度器。
- 默认解析可部署侧开启、可回落到 `standard`，不动 `standard` 行为。
- 先跑 P1 可观察闭环（只提案），再决定是否拆成小队。

**Non-Goals:**
- 不做成一支常驻多人格小队（那是 P3 的 (B) 口子）。
- 不新建推荐引擎（复用 `supply-catalog` 投影做匹配）。
- 不改安装/实化/市场可见性语义、不做自评、不热改进行中会话。
- 不在本 change 里补货架结构化能力标签（那是独立的 supply-catalog 增量）。

## Decisions

### D1. 载体 = 单一常驻人格，非小队
运行时一次一人格；小队当默认会让"谁在跟我说话"含糊且成本高。主理人 = 一个官方 persona + 读/起草/提案工具面。**替代方案**：(B) 小队当默认——更贴合造/评分离，但聊天承载不了多岗同时在线；留作 P3 把轴二/盘账拆出独立成员时的形状。

### D2. 工具面 = 读 + 起草 + 提案，无 apply 级写
显式白名单：`fleet_list`/`fleet_spec_read`/`fleet_turns_read`、业务档案读、`supply-catalog`/`facet_market_pack_read`、`fleet_draft`（只出 diff+预估）、`persona_amend`（候选）、`escalate`。**不含** `fleet_apply`、装 pack、发布、启停、发信。写仍由人批后从既有 UI 触发——满足造/评分离与"提议≠生效"。**替代方案**：给主理人 `fleet_apply` 配"必须在对话里等人批准"的软纪律——放弃，因为纪律靠提示词不可验证，硬边界（工具不给）才可信（沿用 `agent-fleet-architect` 的既有判据）。

### D3. "持续"= 周扫，挂既有周报 sweep 车架
周扫复用 `agent-self-iteration` 的周 sweep 与每人日预算门、同主题去重；产出经 `escalate` 投拍板队列。**替代方案**：常驻守护进程轮询——放弃，违反"不新建第二调度器"且成本失控。

### D4. 业务档案复用 intent profile，增量更新、按用户隔离
底座 = `intent-onboarding` 已采集的角色+待办；主理人在对话中增量补（目标/约束/已装资产/痛点），按用户落 cell store、跨设备一致。缺项标注「未采集」，不臆测。**替代方案**：新开一套 profile 表——放弃，重复存储、易漂移。

### D5. 轴二匹配复用 supply-catalog 投影，不建推荐引擎
输入 = 业务档案缺口 × `supply-catalog` 条目（含 `whenToUse`/provenance/canonical.brief）。输出 = 排序后的"候选 + 为什么"。visibility 门照旧（private/unlisted 不进提案）。缺结构化标签时如实标"粗匹配"。**替代方案**：自建向量推荐——放弃，先把复用跑通，精匹配等 supply-catalog 补标注后再上。

### D6. 默认解析 = 部署开关，未启用回落 standard
在既有 preset 解析层加一个"部署默认人格"开关（env/部署配置），命中且可组合则新空会话默认主理人，否则回落 `standard`；主理人照常出现在"与谁对话"选人面、可改选。**替代方案**：把 `standard` 本身改写成主理人——放弃，会伤害不想被"推销"的用户且难回退。

### D7. 首启"不确定"分支可落主理人
`team-building-first-run` 的「不确定」在启用主理人时路由到主理人（未装如实说明）；团队/专家两条既有通道不变。不新增第四条建队写路径。

## Risks / Trade-offs

- [货架投影缺结构化能力标签 → 轴二只能粗匹配] → P1 如实标"粗匹配"；把补标注拆为独立 supply-catalog 增量，不阻塞提案闭环。
- [主理人变成"推销噪音"，用户反感主动提案] → 复用 `escalate` 的每人日预算 + 同主题去重 + severity，提案进队列不打断对话；默认解析可关。
- [周扫在薄数据下误提改动] → 沿用"证据不足不提案"门槛（连续/独立日/样本量），并把门槛写进 spec 场景。
- [主理人越界想直接改] → 工具面硬边界（无 apply 级写）+ apply 重校验兜底，双保险。
- [默认切换影响既有 standard 用户] → 开关默认关；未启用逐项等于现状；可回退。

## Migration Plan

1. P1：落 persona 种子（官方 starter 助手）+ 读/起草/提案工具面 + 周扫（复用 sweep 车架）→ 只产提案。**可观察、可回退**（关掉周扫即静默）。
2. P2：加部署默认开关 + onboarding「不确定」路由；默认关，逐项等同现状。
3. P3：量足够后把"盘账/选货"拆成独立小队成员，落实造/评分离。
- 回退：关默认开关→回落 standard；关周扫→停止提案；人格/工具面随官方 pack 版本回滚。

## Open Questions

- 业务档案增量更新的字段集与写回想调（可随实现细化，不影响 spec/任务拆分）。
- 选货候选的排序权重（缺口强度 vs 官方优先 vs 成本）——先用"官方优先 + 缺口命中"简单序，观察后再调。
