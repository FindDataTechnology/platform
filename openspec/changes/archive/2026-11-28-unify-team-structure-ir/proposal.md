# Proposal

## Why

「一支智能体团队」在代码里被建模了至少六遍，且彼此没有单一真源：

| 面 | 形状 | 校验所在 |
|---|---|---|
| 模板骨架 | `fleet.members[]`（岗位/槽位/节奏/prompt/依赖） | `server/fleet-template.js` · `parseFleetTemplate` |
| 蓝图 | `boundary/dataSources/fleet/agents/mcpServers/monitoring/acceptance/board` | `server/blueprint-validate.js` |
| pack manifest | `fleet` 段 + `memory.guidance` + 六运行时字段 | `server/routes/packs.js` · `lib/pack-manifest.js` |
| 现役舰队 | Member 行 + 物化任务 + presence | `agent-fleet-core`（`server/routes/fleets*.js`） |
| 编导边 | `orchestration{mode,edges}` | `server/fleet-architect.js` + `agent-fleet-orchestration` |
| 读面派生 | `roster/cadence/kpiSlots/edges/acceptance` | `lib/team-derivation.js` |

后果不是洁癖，是**同一件事两段代码各自判定**：对话里的团队架构师（`agent-fleet-architect`）用 `fleet_draft` 提交的是**ops 增量**（`members[].op = add|update|pause|resume|remove` + `orchestration`），由 `server/fleet-architect.js` 的一段独立校验判合法；而同一支团队走画布/蓝图/模板/manifest 时，合法性由 `parseFleetTemplate` 判。一条 `supervisor/handoff/dispatch` 边在两侧的合法性与语义，各由一份代码决定。多条 spec（`vertical-blueprint-constructor`、`fleet-blueprint-studio`）把「零翻译层 → `parseFleetTemplate`」写成了汇聚点，但**运行时管理者这一侧没有收敛**——它今天不产生一份可与模板/蓝图对齐的结构对象，只产生不可复算的 ops。

这一步是为后面的目标（AI 构建 + AI 运维管理同一支团队）打地基：**先把「一支团队」收敛成一个共享的 `TeamStructure` 值对象，所有声明面是它的投影、所有变更面是它与现状的差分。** 不统一它，任何「AI 管理团队」都会长出第七套表示法。

## What Changes

- **新增唯一正本模块 `lib/team-structure.js`**：定义 `TeamStructure`（岗位树/目标/节奏/KPI 槽/六运行时字段/逐岗记忆章程/工具面收窄/编导边/可售信封），提供一个校验入口与一组纯投影函数。
- **校验入口复用 `parseFleetTemplate`**：`validateTeamStructure(structure)` 的结构校验委托既有 `parseFleetTemplate`（含编导边、唯一岗、目标存活），**不新写第二套结构校验器**；可售信封（boundary/dataSources/board/monitoring/acceptance）委托既有 `blueprint-validate.js`。
- **收敛判据写成测试**：断言模板/蓝图/manifest.fleet/现役舰队读面/编导边/read 派生**六处**都是 `TeamStructure` 的投影或差分——任一处引入旁路字段集或第二套校验即判红（负例自证）。
- **把 `fleet-architect` 的 ops 校验改建在差分之上**：`fleet_draft` 的校验由「手写 ops 规则」改为 `diff(current, desired) → validateTeamStructure → ops`，同一份 `TeamStructure` 定义、同一个校验器；正本从 ops 翻转为 desired-state。
- **删除第二套真相**：随接管删除 `server/fleet-architect.js` 中与 `parseFleetTemplate` 重复的结构校验分支（保留目标存活/漂移/唯一岗这类它独有的运行时判定），使得「结构合法性在哪判」有且只有一处答案。

**BREAKING（内部）**：`fleet-architect` 的 draft 对象在结构上仍向后兼容（`members[].op` 保留为差分的有损表示），但其**校验真源**改为 `TeamStructure`；通过旧校验、结构上却与模板不一致的草稿，从此会与模板给出同一个判定。

## Capabilities

### New Capabilities
- `team-structure-ir`: 一支智能体团队的唯一正本值对象及其契约——单一校验入口、六处声明/读出面的投影关系、取值相等性、投影纯函数性、旁路即红的收敛判据。

### Modified Capabilities
- `agent-fleet-architect`: `fleet_draft` 的 dry-run 校验从「手写 ops 规则」改为「`diff(现状, desired TeamStructure)` 经共享校验器」，语义项（校验必经、阻断错误、apply 重校验、漂移拒绝）不变，但结构合法性的判定来源统一到 `team-structure-ir`。

## Impact

- 代码：新增 `lib/team-structure.js`（正本对象 + 校验委托 + 投影）；改 `server/fleet-architect.js`（ops 校验改建在差分上、删重复分支）；`server/fleet-template.js` 暴露 `TeamStructure` 视图不改变其对外校验语义；`lib/team-derivation.js` 改为接受 `TeamStructure` 输入（向后兼容旧 manifest 入参）。
- 契约：`agent-fleet-core` / `agent-fleet-templates` / `agent-fleet-orchestration` 的行为**不变**（本变更只收敛「表示法」，不改建队/编导/实化语义）；`team-derivation` 与 `fleet-team-release`（工作区根级能力）作为投影消费方接入，其规格不改。
- 测试：新增收敛/负例测试（六处投影断言 + 「引入旁路字段即红」）；不动执行面、调度器、计费、模型选择。
- 部署：纯代码收敛，无迁移、无新表、无新权限。
