# agent-rbac-api-projection Specification

## Purpose

锁定 agent-rbac 故事 `us-rbac-api-projection` 的验收口径：同一份角色策略如何投影出人类后台视图与 Agent 能力视图、策略变更如何让双视图与 MCP 工具清单同步收窄、MCP 工具 schema 如何来自资源动作定义、条件 allow/无条件 deny 在投影中的表现，以及 `#/rbac` 条件录入与标记。作为该故事的声明与执行证据口径。

## Requirements

### Requirement: 同一份策略投影 Agent 能力视图只等于 R × A，每条带 schema

`projectAgent` / `GET /api/rbac/views?view=agent` SHALL 只返回主体被允许的「资源 × 动作」，每条动作 MUST 带来自资源动作定义的 `schema`（对象形状）；未授权资源 MUST NOT 出现在视图里（不是先出现再靠调用时拒绝）。同一时刻 `projectHuman` / `GET /api/rbac/views?view=human` SHALL 保留完整资源目录并把未授权动作标 `allowed=false`；运行时 `POST /api/rbac/authorize` 对未授权动作 MUST 返回 `default-deny`，对已授权动作放行。

#### Scenario: A1 主体 S 的动作集合 A 之外不出现
- **GIVEN** 团队 `legal` 对 `api:/api/mypacks` 授 `read` + `create`，对 `tool:fd-erp-ledger-mcp.*` 授 `call`；主体 `agent:legal-bot`（teamId=legal, roleId=clerk）
- **WHEN** 请求 `GET /api/rbac/views?principal=agent:legal-bot&teamId=legal&roleId=clerk&view=agent` 与 `view=human`
- **THEN** Agent 视图恰含 `api:/api/mypacks`（read/create）与 `tool:fd-erp-ledger-mcp.query_balance`、`tool:fd-erp-ledger-mcp.post_event`（call），每个动作带 schema 对象；`api:/api/rbac/policies`、`fs:/srv/data/*`、`api:erp-ledger/*` 均不出现；人类视图列全 `RESOURCE_CATALOG` 目录且未授权动作（如 mypacks 的 `delete`）`allowed=false`

### Requirement: 策略变更下一请求双视图同步收窄，不出现互相解释不了的清单

策略保存路径（`POST /api/rbac/policies` 同 id 覆盖）SHALL 即时生效（不缓存）：去掉动作后下一次请求 `GET /api/rbac/views` 的 Agent 视图 MUST 少掉该动作，人类视图 `allowedActions` MUST 同步收窄；同一份策略派生出的 Agent 视图（资源→允许动作）与人类视图（资源→`allowed=true` 动作）MUST 逐条一致；`GET /api/rbac/mcp-tools` 工具清单 MUST 与能力视图同步变化；策略撤销后下一次请求立即失去对应资源与工具。

#### Scenario: A2 去掉一个动作 → Agent/人类视图与 MCP 清单同步
- **GIVEN** A1 的同一份策略
- **WHEN** `POST /api/rbac/policies` 将 `api:/api/mypacks` 的动作集合收为 `["read"]`；再将 `tool:fd-erp-ledger-mcp.*` 的团队授权收为仅 `tool:fd-erp-ledger-mcp.query_balance` 并撤销工具授权
- **THEN** 下一次 `GET /api/rbac/views` 中 Agent 视图 mypacks 只剩 `read`、人类视图 `allowedActions=["read"]` 且 `create.allowed=false`，两份视图逐条一致；收窄后 `post_event` 从 Agent 视图、人类 allowed 面与 `/api/rbac/mcp-tools` 一起消失；撤销后两个工具资源从 Agent 视图消失、人类视图同步收窄、MCP 工具清单为空

### Requirement: MCP 工具由能力视图派生，schema 来自资源动作定义，换 server 不改能力形状

`mcpToolsForPrincipal` / `GET /api/rbac/mcp-tools` SHALL 由 Agent 能力视图派生工具：工具 `name` MUST 来自资源动作定义（`toolName` 或资源 slug），`inputSchema` MUST 逐字等于 `lib/rbac-resource-catalog.js` 的 `RESOURCE_CATALOG` 中该资源动作的 `schema`，MUST NOT 由某个 MCP server 自定；`serverName` / `?server=` 只改 `x-mcp-server` 投递标签，MUST NOT 改变 `name` / `description` / `inputSchema` / `x-rbac-*` 能力形状；工具集 MUST 等于能力视图里 `kind=tool`（或带 `toolName`）的资源 × 动作，api 资源不进 MCP 工具面。

#### Scenario: A3 换 server 能力形状不变
- **GIVEN** A1 的策略与主体
- **WHEN** 请求 `GET /api/rbac/mcp-tools?principal=agent:legal-bot&teamId=legal&roleId=clerk&server=alpha-mcp` 与 `server=beta-mcp`
- **THEN** 两次工具清单除 `x-mcp-server` 外完全一致；工具名为 `erp_query_balance` / `erp_post_event`；每个 `inputSchema` 与 `RESOURCE_CATALOG` 对应动作 schema 深度相等；工具集与 Agent 视图中的工具资源动作一一对应

### Requirement: 条件 allow 不从能力视图消失并原样带出条件；无条件 deny 优先隐藏；#/rbac 可录入条件

投影不带调用参数时，带 `conditions` 的 allow 策略 MUST 仍出现在人类视图 / Agent 视图 / MCP 工具清单：动作标 `conditional=true`（verdict `conditional-allow`）并原样带出 `conditions`，MCP 工具 MUST 带 `x-rbac-conditional: true` 与 `x-rbac-conditions` 且描述标明带条件约束；无条件 deny MUST 优先隐藏同资源的 allow（Agent 视图不出现、人类视图 `allowed=false`、MCP 工具清单不含），条件 deny 标在放行动作 `denyConditions` 上；保存面 MUST 400 拒收非法条件且不落库；`#/rbac`（`facet/web/src/RbacView.tsx`）SHALL 支持条件 JSON 录入并在策略表显示 `条件：…` 与 JSON、在投影面板显示 `· 条件` 标记。

#### Scenario: A4 条件 allow 投影 + 元数据 + 无条件 deny 优先 + UI 锚
- **GIVEN** `tool:fd-erp-ledger-mcp.post_event` 的 allow 策略带 `conditions: {"field":"args.amount","op":"lte","value":1000}`；随后同资源/相邻资源再加无条件 deny
- **WHEN** 请求 `GET /api/rbac/views`（human/agent）、`GET /api/rbac/mcp-tools`、`POST /api/rbac/policies`（合法/非法条件）与 `POST /api/rbac/authorize`（amount 500/1001）
- **THEN** 条件 allow 在双视图与工具清单均保留并原样带出条件，MCP 工具带 `x-rbac-conditional` / `x-rbac-conditions`；amount=500 放行、1001 拒绝；非法 op 400 `conditions 非法` 且不落库；无条件 deny 把 `query_balance` 从 Agent 视图与 MCP 清单隐藏（人类 `allowed=false`）而条件工具 `post_event` 仍保留；`#/rbac` 条件 JSON 输入框、策略表 `条件：` 与投影 `· 条件` 标记源码锚齐全，既有 `scripts/browser-check-rbac-conditions.mjs` 在位

### Requirement: 故事场景判据可复跑（自包含测试 + 真 PostgreSQL 探针）

`test/rbac-projection.test.mjs` 与 `test/rbac-api-projection-routes.test.mjs` SHALL 以 `node --test` 直接执行并覆盖 A1–A4（投影单测 + 真 Express loopback 路由 + `#/rbac` 源码锚），不依赖外部数据库/服务，作为 `acceptance.yaml` 四条 `command-succeeds` 声明的判据命令。`scripts/test-rbac-api-projection.mjs` SHALL 在 `FACET_PG_URI` 指向的 PostgreSQL 独立临时 schema（跑完 DROP）上启动真 `registerRbacRoutes` + `createRbacStore` + loopback HTTP 执行 A1–A4，接受 `--story us-rbac-api-projection --scenario A1|A2|A3|A4` 或 `--all`；缺 `FACET_PG_URI` 时 MUST 具名报红（非零退出）而非放绿。

#### Scenario: 四条场景判据可复跑
- **WHEN** 运行 `node --test test/rbac-projection.test.mjs test/rbac-api-projection-routes.test.mjs`，以及（有 PostgreSQL 环境时）`node scripts/test-rbac-api-projection.mjs --story us-rbac-api-projection --scenario A1`（依次 A2/A3/A4）或 `--all`
- **THEN** 自包含测试 11/11 pass（含 A1–A6 投影单测与 A1–A4 路由测试）；真 PG 探针输出 `PASS us-rbac-api-projection A1|A2|A3|A4` 且末行 `RBAC_API_PROJECTION pass`；任一断言不成立或未配置 `FACET_PG_URI` 时带具名 fail 非零退出