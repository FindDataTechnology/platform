# Proposal

## Why

「智能体」在壹座里同时指**包**和**角色**，而角色（专家/persona）这一层是四层物件里唯一**没有管理门**的一层：
它只能靠三处间接落点操作，且缺两件基础事实。

- **没有清单。** 要找一个自己装过的角色，只能打开对话页的选人器往下滚
  （`AssistantPicker`）。「我的」页签里 `MyPacksView` 把角色渲染成不可点的姓名 chip
  （`MyPacksView.tsx:258`）——看不到来源、看不到用量、没有任何动作。
- **单角色退役不存在且唯一解是破坏性的。** `catalog.js` 的 `serialize()` 没有 enabled 维度，
  全仓无 `agentEnabled`/`disabledAgents`。一个 4–6 岗的行业套件里只不想要其中一个角色，
  今天只能**卸载整包**，连带丢掉其他角色的技能与 MCP 接线。
- **用量记了但没有主人可读的路径。** `pack_usage_events` 每回合写 `agent_id`，
  聚合却 `GROUP BY pack_id`，且整条读面是 ops token 门（未配置即 503）——
  「这个专家值不值得留着」这个前提事实，主人自己查不到。
- **已有能力散在三处互不相认的门口：** 选人器行尾 ⚙（`OverlayPanel`，只能增减资源）、
  `/agents?tab=agents` 底部一块只覆盖自建预设的编辑器、`/tuning` 的角色修订候选。
  改的都是同一个集合，界面给了三个不连续的落点。

## What Changes

- **新增角色清单**：在既有 `/agents?tab=mine` 里，于「已安装」「我的创作」之间新增一节
  「我的智能体（角色）」——一行一个角色，呈现名称、来源（包 / 自建 / 本地）、技能数、MCP 数、
  累计回合、最近使用。零新路由、零 layout 注册表改动（marketplace 关闭的部署里 `mine` 仍在，清单照样可用）。
- **单角色隐藏（可逆）**：cell 级偏好（`user_preferences` KV，仿 `toolScope.fullSurface`），
  可随时恢复；不动包 manifest、不卸载、不破坏既有绑定。
- **隐藏只作用于对话面投影**：过滤加在 `getCatalogFor()`（人看的目录/选人器/换防下拉），
  **不加**在 `merged()` / `getChatAgentEntries()` —— 后者是 cron 与舰队派发解析 persona 的唯一权威，
  摘掉会让已绑岗位变成 `Unknown agent preset`。
- **主人可读的按角色用量**：新增一条按 `agent_id` 聚合的读面（窗口内回合数、最近使用），
  鉴权为请求者身份而非 ops token；既有 ops 面按 pack 的聚合与其门禁**一字不动**。
- **动作复用既有写路径**：调整资源 = `PUT /api/agent/overlay`；复制为我的预设 = `POST /api/agent/presets`；
  看修订 = 链到 `/tuning`。**零新写路由**。
- **BREAKING**：无。`/api/catalog` 是外部消费者面（壹座 ops-console、谦面供给脊柱、柏讯工单链），
  本变更只做**纯增量**（新增偏好接口），不改既有字段语义；`hide` 生效后返回的条目集合变小，
  这是请求者本人的偏好，对同身份一致。

## Capabilities

### New Capabilities

- `agent-roster-management`: 「我的智能体」角色清单面的契约——清单的成员口径与每行事实、
  单角色隐藏/恢复的可逆语义与作用边界（对话面 vs 派发面）、行内动作的承接（调整资源 / 复制为预设 / 看修订）
  与失败时逐条如实回执。

### Modified Capabilities

- `agent-catalog`: 可见性从「仅 roles」扩展为「roles ∩ 请求者隐藏集」——在 `GET /api/catalog`
  与 `agents` WS 消息上按请求者身份过滤被隐藏的角色，且该过滤 MUST NOT 影响服务端派发解析所用的条目集合。
- `pack-usage-telemetry`: 新增一条**按角色**（`agent_id`）的聚合读面，鉴权为请求者自身身份；
  既有按 pack 的 ops 聚合与其门禁保持不变，两读面同源（同一张 `pack_usage_events`）。

## Impact

- 代码：`catalog.js`（`getCatalogFor` 增加按请求者的隐藏过滤；`serialize` 增加一个标记字段，纯增量）、
  `db.js`（一对 cell 级偏好读写，仿 `toolScope.fullSurface`）、
  新 `server/routes/agent-roster.js`（`GET/PUT /api/agent/hidden`、`GET /api/agent/usage`）、
  `server/usage-telemetry.js`（新增按 agent 聚合函数）、web 新增一个清单组件并挂进 `AgentMarketPage` 的 `mine` 页签。
- 数据：零 schema 迁移（偏好走既有 `user_preferences` KV；用量读既有表）。
- 契约：`GET /api/catalog` 的返回**集合**可能因本人偏好而变小，形状不变；无路由改名、无运行时重启、
  无 preset roster 变化。
- 与既有 change 的关系：`add-personal-staff-fleet` 与 `fleet-run-workbench` 都不改 `catalog.getCatalogFor`；
  本变更的过滤点与它们不相交。
