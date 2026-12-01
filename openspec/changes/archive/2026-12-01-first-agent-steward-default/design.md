# Design

## Context

See proposal.md — Why. 现状约束：
- 默认人格 `standard`（`DEFAULT_AGENT_PRESET`）；`optimize-steward-default-agent` 已提供部署级 `STEWARD_DEFAULT` 解析到主理人 + steward MCP 面（`steward_profile_read/remember/market_search`）。
- 首启已有一套 surface：`intent-onboarding` 问卷（采集角色/待办→画像）、`first-run-onboarding` 阶段机（new→role_answered→provisioned→done）、`team-building-first-run` 门卡（团队/专家/不确定）、`chat-welcome-state` 布局、`onboarding-guidance` 首结果引导。
- 真实团队数据只读可得：舰队/岗位/回合成败（`fleet-*`）、成果、业务画像（`effectiveIntent`）。周扫（`team-steward-sweep`）已能读这些产提案。
- 主理人的业务画像写面 `steward_remember`（去重/上限/不臆测）已上产。

## Goals / Non-Goals

**Goals**
- 首屏（`first-run`）用户看到**基于真实数据的具体观察 + 一处卡点**，而非空白/泛问候。
- 观察卡给**起步三岔**，各复用既有通道。
- 对话中**增量变熟**：用户自述事实写回画像。
- 全程诚实降级，不编造。

**Non-Goals**
- 不新造建队/造专家写路径、不新调度器。
- 不在本变更内做默认解析（那是 `optimize-steward-default-agent`）。
- 不改市场/安装/可见性语义。
- 不重写首启阶段机与问卷（复用）。

## Decisions

### D1. 第一个 agent = 主理人；本变更交付"首屏价值 + 持续变熟"
默认解析沿用 `optimize-steward-default-agent`（部署开 `STEWARD_DEFAULT` 且可组合→主理人，否则回 `standard`）。本变更不重复该能力，只在欢迎态加"主理人的观察卡"与画像写回；默认仍是 `standard` 的部署里观察卡照常渲染，但不宣称已切换人格。**替代**：把观察卡做成与人格无关的独立面板——放弃，因为它应是"第一个 agent 的主动动作"，绑主理人身份才有意义。

### D2. 观察卡 = 真实只读投影的纯函数派生
输入：舰队/岗位 + 回合成败（`member_turn_daily`/turn 事件）+ 成果计数 + 业务画像（`effectiveIntent`）。输出：`{ observations[], gap?, empty?, error? }`。派生为**纯函数**（可单测），呈现层不含业务判断。数据稀疏→`empty` 显式；读失败→`error` 显式。**替代**：让模型临场总结——放弃，不可核对、易编造。

### D3. 起步三岔全复用既有通道
起一队→团队架构师（`fleet_draft`→diff→人批）；造专家→智能体作者；直接聊→当前会话。三岔的选择在观察卡内完成，**未选择前不做任何安装/实化**（与 `team-building-first-run` 同纪律）。

### D4. 持续变熟走 steward_remember 语义，每轮增量、只写自述
用户自述事实经既有 `steward_remember`（去重/上限/不臆测）写回画像；周扫读它做匹配。写回不触碰团队/市场/在跑会话。**替代**：每轮自动推断画像——放弃，会臆测。

### D5. 观察卡是独立承载位，不顶替提示卡/门卡
在 `chat-welcome-state` 里新增一个槽位，规则：不改变 4 张建议提示卡数量与其跟随专家行为、不隐藏/替换门卡、可与门卡并置、仅 `first-run` 阶段呈现、收起后回到原样。顺序与 `intent-onboarding` 问卷/确认、`onboarding-guidance` 首结果引导互斥协调（任一时刻至多一个前台首启面）。

## Risks / Trade-offs

- [首屏数据稀疏导致观察卡常常"还看不出"，价值不足] → 观察卡在无数据时仍给**唯一可给的真实动作**（如"你还没有团队，要不要起一队"），把空态也变成起点；并在有任一真实信号时优先呈现具体观察。
- [观察卡与门卡/问卷同时出现造成首屏拥挤] → 严格首启阶段互斥 + 槽位顺序固定；提供收起。
- [画像写回把用户随口话记成事实] → 只写显式自述、去重上限、可读回校对；缺项标未采集。
- [与 `optimize-steward-default-agent` 的 delta 冲突（同改 agent-preset-selection）] → 本变更**不改** `agent-preset-selection`，默认解析只作依赖引用；避免两 change 在 sync 时打架。

## Migration Plan

1. P1：观察卡纯派生函数 + 单测（真实数据→观察/卡点；空/失败→显式态）。
2. P2：欢迎态槽位 + 三岔交互（复用既有切换通道），`first-run` 阶段门控。
3. P3：画像增量写回接入每轮（复用 `steward_remember`）+ 与周扫共用。
- 回退：删槽位/关开关即回到今日欢迎态；默认解析仍受 `STEWARD_DEFAULT` 控制，可独立关闭。

## Open Questions

- 观察卡的"一处卡点"选取优先级（连续失败岗 vs 缺报 vs 未采集画像）——先用"连续失败岗优先，其次画像缺口"，观察后再调，不影响本次任务拆分。
