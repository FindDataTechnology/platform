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

## 5. 看板/工作台：能力来源 + 授权资源 + 每用户独特工作台

数据侧正在调整 packs（含 dashboard toolkit 特殊处理），本模型只通过统一声明解析感知看板能力，不修改数据侧 pack。`fd-ability-workbench` v0.7 工作树里的 dashboard spec / versions / proposals / evals / events 与 per-user dashboard 持久化，正好提供了应用层参考实现；下面把二者对齐到同一授权模型。

### 5.1 Dashboard 与 RBAC 的关系：有，而且必须分层

Dashboard 是**复合资源**，不是 Ability：它把若干 Ability/工具/查询/展示单元组织成一个视图，但既不能绕过能力授权，也不产生新的能力本体。RBAC 与 Dashboard 有三层关系：

1. **资源门**：看板本身受 `dashboard:<scope>:<id>` 资源约束，最低动作是 `read`（打开/嵌入）、`update`（改布局/保存）、`call`（批量刷新/执行入口）、分享/发布。看板的 `requiredGroups` 只是声明式可见性，最终裁决仍走统一 RBAC 执行门，不另建一套看板权限系统。
2. **组件门（授权不传递）**：打开看板不等于获得看板内所有 Ability 的调用权。渲染时按挂载门过滤掉无权组件或显示占位；每个 widget 的执行/下钻/导出还要对 `ability:<id>`（或 `mcp:<server>/<tool>`）单独过一次执行门。看板级 `call` 只能做入口校验，不能替代逐组件裁决。
3. **投影门（同源不同视图）**：同一份看板对不同 principal 返回不同的已授权投影——无权限组件被裁剪，viewer 的敏感字段按现有脱敏规则处理，个人覆盖（布局/筛选/选中 Ability）只叠加在投影之上。这样才同时满足「权限控制」和「不同用户拥有独特工作台」。

| 动作 | 资源示例 | 建议角色模板 | 说明 |
| --- | --- | --- | --- |
| 查看/嵌入个人或共享看板 | `dashboard:team/xxx` | `viewer` | 只投影已授权的组件与字段，不隐含执行权 |
| 编辑自己的个人工作台（布局/筛选/选中/参数） | `dashboard:self:<desk>/<id>` | 任意已登录 principal（仅本人） | 个人组合层，自服务，不改共享定义 |
| 保存为团队模板/发布/分享 | `dashboard:team/xxx` | `approver` 起 | 这是对外生效动作，必须与个人编辑分开授权 |
| 批量刷新/执行 | 逐组件的 `ability:<id>` 的 `call` | 由组件权限决定 | 看板级 `call` 仅作入口检查，不放大权限 |
| 提交变更提案/运行看板评测 | `dashboard:<id>` | `reviewer` 起 | 提案不直接生效，评测记录结果 |
| 审批提案/回滚版本/导出审计 | `dashboard:<id>` | `approver` / `admin` | 决策写审计；显式 deny 优先 |

### 5.2 每用户独特工作台的对象模型

- **看板实例按 principal 隔离**：实例键至少为 `tenant_id + user_id + desk_id + dashboard_id`；每个实例有不可变版本历史、当前激活指针、布局/筛选/选中项/参数等个人 overlay。
- **共享模板是引用源，不是副本**：pack 的 `dashboards[]`、内置看板或团队发布的模板提供初始 spec 和能力声明；个人工作台只保存「引用 + overlay」，不复制 Ability 本体，也不把看板计入 Ability 数量。
- **自迭代回路属于实例**：交互事件、候选提案、评测结果、版本恢复都挂在个人/共享看板实例上；采纳前不改变全局模板或 Ability。
- **与工作台权限的衔接**：`desk_scope`、租户隔离解决「能看到哪些研究台」；个人 overlay 解决「这个用户的工作台长什么样」。两者都不能替代逐组件执行门。

### 5.3 对 `fd-ability-workbench` v0.7 工作树的核对结论

已核对（只读，未改动对方正在写的文件）：v0.7 新增 `dashboard.py`、`dashboards/dashboard_versions/dashboard_events/dashboard_proposals/dashboard_eval_runs` 表，以及 `dashboard.manage / dashboard.evaluate / dashboard.propose / dashboard.run` 四个 action；个人实例按 `tenant_id + user_id + desk_id + dashboard_id` 存储，带版本、提案、评测、事件、模板导出，与此处模型一致。需要对齐的两点：

- **个人编辑与发布模板拆权**：目前 `save_dashboard_as_template` 用的是 `dashboard.manage`，而 analyst 也拥有该 action；按本模型，analyst 可自服务编辑自己的个人工作台，但保存为团队模板/发布应要求 `approver` 以上（或独立 action，如 `dashboard.publish`），避免个人编辑权悄悄升级为团队发布权。
- **run 与组件执行门分离**：`dashboard.run` 目前 aggregate 到看板级；执行每个 widget 时仍要逐 Ability 做 `call` 裁决，viewer 的投影/脱敏规则也要覆盖看板响应，而不只覆盖单 Ability 抽屉。

## 6. 后续项（按依赖顺序）

1. 看板资源注册到统一资源命名，补 `dashboard:*` 的 RBAC 策略模板与 `/api/dashboards` 可见性过滤测试（等待数据侧 packs dashboard toolkit 变更稳定后接入同一 `normalizeDashboardDeclarations`）；按 §5.3 先拆分个人编辑权与模板发布权。
2. 个人工作台持久化（按 principal 保存布局/Ability/看板引用）与挂载门快照联动，交付个人工作台 API 与可见面；可直接参考 `fd-ability-workbench` v0.7 的 dashboard spec/versions/proposals/evals/events 结构，但授权口径以本模型为准。
3. 挂载门在执行路径（ACP/spawn/resolve）逐步接入：先 shadow 记录，再 enforce；执行门复用现有 `evaluateToolCall` 与决策审计。
4. 能力域绑定管理 API/看板：支持一个 Ability 多域绑定（`relation=owns/calls/planned`）、解绑不改 Ability 本体、共享 Ability 去重计数。

## 7. 运行时落地（2026-12-30 Batch 5–7）

§6 的 1、2 项已实现并进入 FACET 运行时；3、4 项保留为后续执行门深化项：

- **资源命名与授权点**：`lib/dashboard-rbac.js` 提供 `dashboard:<key>`、`dashboard:self:<kind>:<id>`、`dashboard:team:<id>` 三类资源键、声明式 `requiredGroups` 组门、角色模板匹配（组绑定 + 显式 assignment）；`facet/dashboard-rbac.js` 复用 `lib/rbac-decision.js` 单一裁决点，逐次写入 `rbac_decisions`。
- **看板挂载门**：`GET /api/dashboards` 在 RBAC 存储可用时逐条过滤，返回 `rbac:{filtered,omitted}`；pack 看板静态路由与 solution 发布看板先校验 `requiredGroups`，再校验 `dashboard:<key>` 的 `read`，通过后才发文件。
- **看板入口 + 逐组件执行门**：新增 `POST /api/dashboards/authorize`（body `{dashboardKey, widgets}`）。先裁决看板入口 `call`，再对每个 widget 的 `ability:<id>` 单独裁决 `call`；看板入口允许不会传递为 widget 允许。任一拒绝返回 403 + `deniedWidgets`。
- **角色模板与显式绑定**：`rbac_role_templates` / `rbac_role_assignments` 表与 `/api/rbac/role-templates`、`/api/rbac/role-assignments` 读写接口；默认种 viewer/reviewer/approver/admin 四档。写接口要求平台管理员（`user.isAdmin` 或 `owners` 组），防普通用户自提权；`#/rbac` 可见面展示角色模板与显式绑定。
- **个人独特工作台**：`workbench_dashboards / workbench_dashboard_versions / workbench_events / workbench_templates` 按 `user + desk + dashboard` 隔离，个人工作台只保存引用与 overlay（布局/选中 Ability/引用看板），不复制 Ability、不计入 Ability 总数；`GET /api/workbench`、`PUT /api/workbench/:dashboardId`、版本历史/恢复、发布团队模板接口已接入；`#/workbench` 可见面可编辑、保存、恢复与发布。个人编辑默认放行且受显式 deny 约束；发布团队模板默认拒绝，仅平台管理员组或 approver/admin 角色模板放行。
- **覆盖总账**：`public/ability-coverage.json` 对 38 个未被 Ability 引用的公开页 skill 逐条定性（24 个 `non_ability` 子资产、14 个 `excluded` 导览/工具文档），`buildAbilityInventory` 输出分类计数与 `unresolved_gaps`，`/api/ability-inventory` 与看板卡片展示；当前缺口 0。另补 7 条 Ability（`data-source-discovery`、`literature-evidence-search`、`investment-committee-workflow`、`content-studio-artifacts`、`video-content-team`、`content-production-team`、`website-content-team`），按 Ability 所属 pack 校验展示正确收回跨 pack skill 引用；总账 64 Ability / 64 binding，skills 覆盖 211/249，toolkits 覆盖 18/18，Catalog issues 0、unassigned 0。
