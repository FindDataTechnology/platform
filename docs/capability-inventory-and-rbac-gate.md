# 能力总账、能力域绑定与 RBAC 授权门（含看板/工作台权限模型）

> 2026-12-30。状态：本文件给出统一对象模型与第一批落地口径；`abilityCatalog` / `domainBindings` 已进入 canonical 数据模型，`/api/ability-catalog`（schema_version 2）与 `/api/ability-inventory` 提供唯一资产盘点。RBAC 门和「每人独特工作台」是同一模型下的下一层运行时能力。

## 1. 结论：五个对象不要混

| 对象 | 定义 | 是否计入 Ability 数量 |
| --- | --- | --- |
| **Ability** | 全局唯一、可版本化、可复用的能力对象；能力本体不内嵌于某个能力域，跨域共享同一份 | 是（去重后） |
| **Capability Source（能力来源）** | Skills（pack 内/catalog/平台扩展）、Toolkits、MCP servers/tools、Dashboards/工作台、平台层资源。由多个来源组合成一个 Ability | 否（按唯一资产单独盘点） |
| **DomainBinding（能力域绑定）** | 能力域与 Ability 的多对多关系：`domainId, abilityId, relation(owns/calls/planned), channel, status, priority`。绑定不是复制，改绑不解耦也不复制能力本体 | 绑定条数不等于 Ability 数 |
| **Pack** | 安装/交付壳。pack 携带 sources（skills/toolkits/dashboards/MCP 声明）或引用 Ability；pack 本身不是 Ability | 否 |
| **RBAC Gate（授权门）** | 位于「智能体 → Ability/资源」之间的策略与裁决平面：挂载门 + 执行门 + 角色模板 + 决策审计 | **否** |

一句话：**Ability 是所有能力的全局集合；能力域调用/拥有部分 Ability；RBAC 是能力与智能体之间的一道门。**

## 2. 数据模型与 API 落地

### 2.1 canonical 数据面

`web/public/domains.json` 与 `facet/web/public/domains.json` 保留 `domains[]` 只描述能力域本身，新增顶层：

```jsonc
{
  "abilityCatalog": [
    { "id": "matter-workspace", "label": "法律事项工作台", "packId": "...", "skills": ["..."], "toolkits": ["..."] }
  ],
  "domainBindings": [
    { "domainId": "law-workbench", "abilityId": "matter-workspace", "relation": "owns" }
  ]
}
```

- 旧的 `domains[].abilities[]` 不再作为提交源；前端与服务端读取时通过同一语义的 hydration 函数把顶层 `abilityCatalog + domainBindings` 投影成 legacy 视图（`web/src/lib/domainsRender.ts::hydrateDomainAbilities`、`facet/domain-abilities.js::hydrateDomainsPayload`）。payload 没有顶层字段时仍兼容旧 inline 形态。
- 共享 Ability 只存一份，多个能力域通过多条 binding 绑定；`summary.abilities` 是全局唯一数，`summary.bindings` 才是绑定关系数。
- 运行时 ConfigMap 拆成两份挂载：`domains.json`（能力域主体，~212 KiB）与 companion `ability-catalog.json`（`abilityCatalog` + `domainBindings`，~39 KiB），由 `lib/domains-catalog.js` 逐请求合并后通过 `/domains.json` 输出；这样避开 ArgoCD last-applied annotation 的 256 KiB 上限，并为后续细分领域 Ability 增长留出空间。本地 dev / 离线仍读单文件（顶层字段已存在时不再读 companion）。

### 2.2 服务端 API

- `GET /api/ability-catalog`：保持 `ability-catalog/v1` 兼容，新增 `schema_version: 2`、顶层 `abilities[]`（含 `domainIds[]`）、`bindings[]`、`inventory`。`summary.skills/toolkits/packs` 改为**唯一资产数**；旧的引用次数求和保留在 `summary.refs`。
- `GET /api/ability-inventory`：唯一资产盘点，覆盖公开已发布 packs：
  - `packs.total / with_skills / with_toolkits / with_mcp / with_dashboards`
  - `skills.unique / refs / covered_by_abilities / uncovered_by_abilities`
  - `toolkits.unique / refs / covered_by_abilities / uncovered_by_abilities`
  - `mcp.servers_unique / tools_unique / tool_pairs_unique`
  - `dashboards.declarations / unique_ids / packs_with_dashboards`
  - `abilities.total / bound / unbound / bindings`
- 动态资产（RBAC 策略、MCP 目录、skills catalog、平台组件）继续走各自的动态读面（如 `/api/infra/overview`），不写入 `domains-catalog` ConfigMap；ConfigMap 只承载较稳定的能力域+Ability 声明。
- `buildAbilityInventory` 读取 pack manifest 时统一经过 `normalizeToolkits` 与 `normalizeDashboardDeclarations`，兼容数据侧对 dashboard/toolkit 的特殊声明形态（legacy `manifest.dashboard` 与 `manifest.dashboards[]` 同步识别），不另造一套解析。

### 2.3 看板可见面

`#/abilities/board` 新增「能力资产总账」区：展示全局 Ability/绑定数、唯一 skills/toolkits 及覆盖率、公开 packs、MCP 服务/工具、看板声明数；并明确标注 **RBAC 授权门不计入 Ability 数量**，提供 RBAC 页入口。`#/abilities` 与领域详情通过 hydration 保持原有展示不变。

## 3. 盘点口径修正（唯一资产 ≠ 引用次数）

之前 `/api/ability-catalog` 的 `summary.skills=188`、`summary.toolkits=23` 是各 ability 引用次数之和；线上真实唯一资产需要去重并跨公开 pack 盘点。以 2026-12-30 线上快照为例：

| 口径 | 数字 | 说明 |
| --- | --- | --- |
| 能力域 | 17 | domains.json |
| 全局 Ability（去重） | 57 | `/api/abilities` 已发布 57 条，一域一条声明但全局唯一 |
| 能力域→Ability 绑定 | 57 | 当前 1 binding/ability，后续可多域共享 |
| 绑定 pack（去重） | 22 | 23 个 backing 引用里法律工作台被 serious-text/law-workbench 共享 |
| 公开 packs（`/api/packs`） | 48 | 其中 5 个 pack 无 skills |
| 公开 packs 唯一 skills | 249 | manifest 去重；累计引用 262 |
| 公开 packs 唯一 toolkits | 18 | 累计声明 21 |
| 公开 packs MCP 服务 | 16 | toolkit 声明 |
| 公开 packs allowTools 工具动作 | 166 | 224 条引用去重；按 server::tool 对为 168 个（同名工具可跨服务） |
| 独立 skills catalog | 112 | 与公开 packs 重名仅 8，公开 skill 名称并集约 353 |
| 未被任何 Ability 覆盖的公开 pack | 26 个 / 85 个唯一 skill | 能力总账要暴露的缺口，不强行折算为 Ability |
| 公开 packs 看板声明 | 40 条声明 / 15 个唯一 id / 38 个 pack 含看板 | `normalizeDashboardDeclarations` 统一解析 legacy `dashboard` 与 `dashboards[]`；已安装运行态快照另计 20 个 dashboards（内置 4 + 平台层 7 + 已安装 pack 9） |
| 平台层动态面（viewer 快照） | RBAC 生效策略 2517；MCP 可见服务 32、声明工具 516；有效 skills 116 | 来自 `/api/infra/overview`，属于动态运行态，不作为 Ability 计数 |
| RBAC | 是授权门，不计入 Ability | 2517 条策略、默认 deny、决策审计 20 条（20 放行 / 1 拦截）是当下 viewer 视角快照 |

> 注意：公开 packs 的 48/249/18/166 是公开目录口径；平台层/MCP/skills/RBAC 的 20/516/116/2517 是认证 viewer 的运行态快照，两者不要相加成同一分母。

## 4. RBAC 作为授权门：两层门 + 角色配置

RBAC 不做成 Ability 层，也不参与 Ability 计数；它挂在智能体与能力之间：

1. **挂载门（mount gate）**：智能体请求挂载 Ability/pack/看板时，按 `principal`（user/agent/team/role/service）、角色模板和策略过滤可挂载集合，生成带 `grantedPermissions` 的 mount snapshot；未授权项不进入智能体上下文。
2. **执行门（execution gate）**：每次调用工具/动作/资源/看板操作时裁决一次 `allow / deny / approval`，写同 schema 的 decision audit；未知 action fail-closed，撤销下一请求生效（策略不缓存）。

角色模板建议（可配置，不硬编码；按平台基线 → 领域模板 → agent 绑定逐层收窄）：

| 角色模板 | 默认能力 | 典型范围 |
| --- | --- | --- |
| `viewer` | 读取已发布 Ability/目录/看板（`read`）；不可执行写操作 | domain / tenant / team |
| `reviewer` | viewer + 查看草稿/评审、读取版本与证据 | domain / team |
| `approver` | reviewer + 发布/晋级/审批类动作（`update`/`call` 白名单） | domain / team |
| `admin` | 领域内全部动作；仍然受平台基线和显式 deny 约束 | domain / tenant |
| `agent` 绑定 | 只能收窄，不能放大团队/角色模板；按 `agentId` + `roleId` 绑定 | agent |

- 配置维度：`principal`、`role`、`domain`、`tenant`、`team`、`agentId`、动作（沿用 `read/create/update/delete/call`，能力挂载与工具调用映射到 `call`/`read`）、资源（`ability:<id>`、`pack:<id>`、`dashboard:<id>`、`mcp:<server>/<tool>`、目录前缀）、条件（时间/环境/风险）、`mode=shadow|enforce`。
- 优先级固定：显式 deny 优先于 allow，未命中走默认档；平台基线不能被领域/agent 放大；支持 shadow 先观察再 enforce。
- Ability manifest 只声明 `required permissions/actions` 与 `skills/mcpServers`，不内嵌策略；策略/角色模板/决策记录属于 RBAC 平面，不是 Ability。

## 5. 看板/工作台：能力来源 + 权限门 + 每用户独特工作台

数据侧正在调整 packs（含 dashboard toolkit 特殊处理），本模型只通过统一声明解析感知看板能力，不修改数据侧 pack：

- **看板是能力来源，不是 Ability**：pack 通过 `manifest.dashboards[]`（或 legacy `manifest.dashboard`）声明看板；平台层/内置看板也进入同一能力目录。它们计入 `inventory.dashboards`，不计入 Ability 数量。
- **权限控制**：看板 visibility 默认受当前身份与 requiredGroups 约束；后续把看板操作纳入 RBAC 执行门，资源形如 `dashboard:<packId>:<dashboardId>`（或平台看板 `dashboard:<id>`），动作映射 `read`（查看/嵌入）、`update`（改布局/配置）、`call`（执行看板内操作）；导出/发布/分享走 `approver` 以上角色模板。deny 优先，决策写审计。
- **每用户独特工作台**：工作台是某个 principal 的**个人组合层**（绑定/收藏的 Ability、看板模块、布局、默认上下文），引用全局 Ability 与看板而不是复制它们；可保存为个人草稿、团队模板或领域模板。渲染/打开时由挂载门过滤出该用户可用的能力与看板模块，执行时再由执行门逐次裁决；因此「不同用户拥有不同工作台」不等于「每人一份 Ability」。
- **权限配置面**：角色模板管理（viewer/reviewer/approver/admin）、领域/团队/agent 绑定、看板资源范围、影子/强制切换和决策审计；与 `#/rbac` 现有策略/决策/表面读面共用同一裁决内核。

## 6. 后续项（按依赖顺序）

1. 看板资源注册到统一资源命名，补 `dashboard:*` 的 RBAC 策略模板与 `/api/dashboards` 可见性过滤测试（等待数据侧 packs dashboard toolkit 变更稳定后接入同一 `normalizeDashboardDeclarations`）。
2. 个人工作台持久化（按 principal 保存布局/Ability/看板引用）与挂载门快照联动，交付个人工作台 API 与可见面。
3. 挂载门在执行路径（ACP/spawn/resolve）逐步接入：先 shadow 记录，再 enforce；执行门复用现有 `evaluateToolCall` 与决策审计。
4. 能力域绑定管理 API/看板：支持一个 Ability 多域绑定（`relation=owns/calls/planned`）、解绑不改 Ability 本体、共享 Ability 去重计数。
