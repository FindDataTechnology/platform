# Proposal

## Why

生产实测（cell `1da519d4c1c0bf89`，29 天、14560 回合）舰队被害率 37.6%，失败高度集中：`budget` 45%、`timeout` 32%、`model_upstream` 19%（合计 96%）。系统**已经**能把它们归好类并给出「结论 + 证据 + 一条动作」（`fleet-failure-diagnosis`，已落地）——但那条动作只是**一个指针**（「为这些岗位配置备选模型」），不是一次**落地**：主人看到红色岗位卡，仍要自己动手去驾驶舱逐岗改。更刺眼的一条实测：`deepseek-v4.1-flash` 月额度用掉 75.8%、`glm-5.3-flash` 只用 2.65%，而 **206 个岗里只有 2 个声明了 `fallback_model`**——本该由一个健康备选接住的失败，绝大多数没人接。

也就是说：**诊断已经有了，闭环没有。** 没人把「诊断出的结构病灶」变成「一份可批准的结构修复」，也没人在修复落地后回头看它到底有没有用。

变更 ① 已把「一支团队」收敛成唯一正本 `TeamStructure`，并备好了三件工具（均已在 `lib/team-structure.js` 实现并测试）：`membersFromLive`（现役行→正本成员）、`diffTeamStructure`（现状 vs 目标→变更集）、`validateTeamStructure`（单一校验入口，委托 `parseFleetTemplate`）。这一步在正本上多出一个**运维管理者**：它把诊断读成一份 `diff(live, desired)` 的结构修复，走既有批准与落地车道，落地后下一轮复验并如实回报「好没好」。**不新写面、不新起第二调度器、不持批准/发布工具。**

## What Changes

- **新增一个「运维管理者」岗位类型**：作为团队里的一个节奏岗运行（复用既有 fleet post / cadence / organs），按节奏读诊断 → 产出**结构修复草稿** → 走批准 → 落地 → 下一轮复验。它是一支**团队**，不是一个新服务进程。
- **诊断→结构修复是 `diffTeamStructure` 的派生，不是自由发挥**：每类 `error_kind` 映射到一组**允许的结构动作**（`budget`→补 `fallbackModel`／降 `effort`；`timeout`→调 `cadence.turnTimeoutMs`／换更快的 `model`；`model_upstream`→补 `fallbackModel`／换模型）。修复草稿 SHALL 是这些动作在现役 `TeamStructure` 上的差分，呈现为现状→目标的 diff + 成本预估；**不得**引入诊断外的改动键。
- **一份诊断事实不足就不提案**：无证据（额度表读不到、无失败回合）时，管理者 SHALL 报「无可提案的修复」，MUST NOT 凭语气编一条。
- **落地只走既有车道**：修复草稿经既有 `fleet_draft` 通道校验、呈现 diff，主人批准后经既有 `fleet_apply` 落地（带 revalidate + 漂移拒绝）。管理者工具面**结构性地**不含 approve/publish/cast/apply 写工具——「未批准不落库」由工具面保证，不由 persona 自述。
- **落地后复验是义务**：修复生效后的下一窗口，管理者 SHALL 重读同一 `error_kind` 的分组计数并如实回报「改善 / 未见改善 / 证据不足以判定」，MUST NOT 在无证据时宣称「已修复」。
- **可回滚**：一次修复产出可寻址的修复标识；回滚 = 重发上一版结构（复用 `fleet_apply` 的上一版结构），MUST NOT 手工改成员行。

**BREAKING**：无。既有诊断读面、`fleet_draft`/`fleet_apply`、owner-inbox 批准车道语义不变；本能力只是**新增一个消费它们的岗位**。

## Capabilities

### New Capabilities
- `fleet-ops-manager`: 「运维管理者」岗位契约——诊断→结构修复差分的允许动作映射与「证据不足不提案」、经既有 draft/apply + 批准车道的零第二写路径、落地后复验的如实三态回报、可回滚。

### Modified Capabilities
<!-- 无：本能力整体消费既有诊断/架构师/批准/角色能力，不改它们的 requirement。管理者渲染 diff→ops 后走既有 fleet_draft，故不依赖也不改动 3.x desired-state 翻转。 -->

## Impact

- 代码：新增 `lib/fleet-ops-manager.js`（诊断→`diffTeamStructure` 修复派生，纯函数，可单测）；执行面是一个岗位，登记进 fleet 模板/种子，工具面窄化（仅 `fleet_turns_read`/诊断读 + `fleet_draft` + 提案，无 apply/publish）。落地复用 `server/fleet-architect.js` 既有 draft/apply，不改其结构校验（3.x 未做前不依赖它）。
- 数据：无迁移、无新表；修复草稿进既有草稿/提案池，落地走既有成员写入。
- 依赖：`lib/team-structure.js`（变更 ①，已实现+测试 22/22）、`fleet-failure-diagnosis`（已落地）、`owner-inbox`（批准）、`role-system`（器官/章程）。
- 边界：管理者「管编制不管作战」——只提结构修复（模型/备选/节奏/工具面），不派活、不做实时指挥。
- 测试：修复派生纯函数单测（每类 error_kind 的允许动作 + 证据不足不提案 + 差分可复算）；复验三态单测。
