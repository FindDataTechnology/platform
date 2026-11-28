# Design

## Context

三层各自持有能力声明，且方向被写死：

| 层 | 持有 | 位置 |
|---|---|---|
| pack manifest | `skills[]` / `mcpServers[]` / `memory` / `console` | 发布单元 |
| `fleet.members[]` | 编成（cadence / kpiSlots / orchestration）——**不持有能力** | 团队声明 |
| `agents[].resources` | `skills` / `mcpServers` / `mcpTools`（收窄） | 角色声明 |

两处硬约束：

1. `lib/pack-manifest.js` 要求 `agent.resources.skills` 是 pack 声明的子集，否则拒绝；
2. `lib/agent-serving.js::roleSkills()` 对查不到的声明 `filter(Boolean)` —— 静默丢弃。

`lib/pack-pillars.js` 提供 memory / toolkit / dashboard 三支柱，**没有 skills**，且已被 5 个面消费（市场卡片、详情页、萬星控制台、团队控制台、机器面）。`lib/team-derivation.js` 刻意与支柱并行，其文件头明确写了「不把 team 折进 pillar」的三条理由，并有测试断言 `deriveTeam()` 不返回 toolkit/memory 值字段。

## Decisions

### 1. 三轴正交，不做推导

`origin` / `visibility` / `scope` 是三条独立轴。这是「要么给分类，要么完全解耦」的落点：`scope` 是**逐条目**的分类，不是逐层的默认值。

反例（被拒绝的方案）：用 `origin` 推 `scope`（比如「evolved 的都 local」）。那会强制一种产品主张，而我们做的是通用产品——同一个自演化能力也可以是团队共享的。

### 2. 放开「必须是子集」，但保留两处硬约束

放开 `resources.skills` 的子集要求，改为「扩展须带 lineage」。**不放开**：
- 名称格式与去重（结构合法性）；
- `resources.mcpServers` 必须引用 pack 已声明的 server。

理由：MCP server 是**连接配置**（URL、凭据），不是可以凭空长出来的能力。让角色凭空声明一个 server，等于让声明本身成为凭据注入面。skills 是内容，可以演化；servers 是接线，不能。

### 3. `deriveCapabilities` 包装而非取代 `derivePillars`

`derivePillars` 已被 5 个面消费。新模块内部调用它来补齐 memory / toolkit / dashboard 三面，只新增 skills 面。这样既有消费者零改动，风险最小。

被拒绝的方案：重写支柱。那会同时改动 5 个面，且丢掉支柱已有的 `invalid` 态与 errors 路径。

### 4. team 层不持有能力，只做引用

现有 `team-derivation.js` 的既有决策被保留：team 回答「怎么编成」，pillar/capability 回答「有什么能力」。团队视角的 `deriveCapabilities(scope=team)` 是**各岗能力的并集视图**，不是 team 自己再存一份。

代价：team 不能给成员「加」pack 没有的能力。这是刻意的——否则 pack 不再是能力的真源，而团队变成了第二个真源。

### 5. lineage 必填但内容宽容

`lineage` 只要求 `{ from, at }` 或 `origin: "new"`。不校验 `from` 指向的条目是否仍存在——那会让一条演化链因为上游消失而失效。悬空的 lineage 是历史事实，不是错误。

### 6. `unresolved` 的四种原因取闭集

`not-declared` / `not-visible` / `server-unavailable` / （显式空）。闭集是为了让读面能给出确定的一句话，而不是把原始错误抛给用户。

## Risks

- **放开子集后，pack 的「承诺清单」不再等于运行时的能力集。** pack 说「我提供 A/B/C」，agent 装了可能多出 D。缓解：读面区分 `origin=pack` 与 `origin=agent` 两组展示，买家看得到「包里有什么」和「这个 agent 多长出了什么」。
- **`visibility` 默认 private 会让现有读面「变少」。** 现有 241 个 skill 里 86 个已经是 `group` 可见。落地时必须把既有的 `group` 映射到 `tenant`，否则会一夜之间把一批可见能力变没。这是本期最大的回归风险。
- **`agent-decides` 档让 agent 能写自己的能力面。** 必须限定为 `scope=local` 且不得覆盖 `origin=pack` 的条目，否则一个租来的 agent 能改掉提供方声明的东西。

## Open Questions

- `unify-team-structure-ir` 落地时，团队结构是否直接吃 `deriveCapabilities(scope=team)` 的并集视图？两条 change 需要在实施期对齐，否则会各造一份。
- 演化策略放在 pack 声明、团队声明还是部署配置？三处都合理，倾向部署配置（它随部署变化，不随内容版本变化）。