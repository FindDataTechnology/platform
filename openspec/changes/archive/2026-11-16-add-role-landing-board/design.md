## Context

动机见 `proposal.md`。现有约束（都是读过代码确认的，不是推测）：

- **布局链已存在且是唯一事实源**：`packages/core/src/lib/surfaces.ts` 的 `resolveLayout` 产出三个容器的 slug 列表，`server/layout.js` 的 `resolveForUser` 组装四层（factory → deployment → role → user）后经 `GET /api/config` 的 `resolvedLayout` 一次性交给前端，前端不重算优先级。任何落点逻辑若在浏览器里再算一遍，就制造了第二个事实源。
- **可见性链条的语义是「只减不增」**：`resolveContainer` 里每层只能收窄并重排，空数组被当作「不收窄」（`survivors.length` 判断），部署隐藏终局。落点不能复用这套语义——见 D1。
- **角色层有两个来源**：部署层的 `rolePresets[role]`（管理员显式指定）优先级高于平台策展的 `recipe.layoutPreset`（`server/layout.js` 的 `rolePresetFor` 即 `recipePresetFor`）。落点应镜像这个两段结构，而不是另造。
- **`/` 与未匹配路径今天硬编码落 `/chat`**（`web/src/App.tsx:384` 与 `:476`），且 `loadAppConfig()` 在 `main.tsx` 里**先于**首次渲染完成（1.5s 超时、失败保留默认值）——所以落点在首帧就可判定，不会出现「先闪 Chat 再跳走」。
- **`Navigate` 已拒绝绝对 URL**（`App.tsx:81` 的注释与实现：绝对地址会被当成路径）。落点校验在服务端仍要做，但前端不是唯一的门。
- **托管的双面**：网关 `gateway/layout.js` 存部署层并用 `x-forwarded-layout` 头盖章给 cell；其 `headerValue()` 在「工厂默认 + 无角色映射 + 无隐藏」时返回 `null`（不盖章）。新增字段必须算进这个短路条件，否则「只配了落点」的部署会静默丢字段。
- **看板凭据态只有前端知道**：`BOARD_CREDENTIAL` + `boardAvailable()` 在 `web/src/lib/appCatalog.ts`，数据来自 `/api/connections`。服务端不持有连接状态。

## Goals / Non-Goals

**Goals:**

- 一个角色的「从哪一页开始」成为布局链的一等字段，经既有四层链解析、经既有 `/api/config` 交付。
- 落点的不合法形态在**写入时**被拒（预设校验、管理员提交、env 解析），而不是在用户打开应用时才崩。
- 落点永远落在一个**该用户此刻真的能用**的面上：可见性由服务端保证，凭据态由前端复用既有判据保证。
- 全部不配置时与今天逐字节等价。

**Non-Goals:**

- 不改 `resolveContainer` / `resolveLayout` 的可见性算法（落点走另一条路径，见 D1）。
- 不引入用户级落点覆盖（`WorkbenchPanel` 是它的归宿，另案）。
- 不改线看板适配器、块契约、副驾聚焦预设逻辑——落点只改变**入口**，不改变看板本身。
- 不为落点做客户端缓存或 localStorage 记忆（会与角色默认打架）。
- 不修 `recipe.prompts` 与空壳 `PACK_GUIDES` 的死通道（`chat-welcome-state` 的事，spec 里已登记为 reserved）。

## Decisions

### D1 落点用「最具体者胜」，不复用可见性的收窄链

**决策**：优先级 `用户层 → 角色层（部署 roleLandings → recipe.landing）→ 部署默认 landing → /chat`，第一层有值即胜出，不与更宽层的值合并。

**理由**：可见性是「集合裁剪」，多层的语义是交集，所以最窄层（用户）在最右、结果单调不增；落点是「单值选择」，交集没有意义——两个不同的落点做交集只会得到空。用收窄语义实现会写出「用户层声明 `/fleets`、角色层声明 `/apps`、于是两者互相隐藏」这种没人能预测的行为。把方向写反这件事必须在 spec 里明说（已写进 `layout-configuration` 的 ADDED 需求），否则下一个人一定会按收窄实现。

**备选**：(a) 让落点也走 `LayoutPreset` 的容器数组，用「第一个元素」当落点——把单值塞进有序列表，语义靠位置，被重排就坏，弃。(b) 只允许部署级落点，角色差异靠部署 hand-write 三份预设——可维护性差且 recipe 已经在策展角色差异，弃。

### D2 落点放进 `LayoutPreset` 而不是独立的 landing 配置对象

**决策**：`LayoutPreset` 增加可选 `landing?: string`，不升 `version`。

**理由**：预设是「一个人拿到的工作面」，落点是这个面的入口，属于同一件事；放在一起使 recipe 的 `layoutPreset: "simple"` 与落点能一起被一条 chain 解析。`version` 是给「存储形状不兼容的演进」用的，**加可选字段不是不兼容演进**——升版本会让存量预设被判为旧版，凭空制造迁移工作。spec 里「version 字段是为了后续扩展」这句正是为这种加法写的。

**备选**：独立 `landings: { role: path }` 部署文档——等于把角色映射复制一份到预设之外，而 `rolePresets` 已经是那份映射，会直接产生两套「角色→配置」字典，弃。

### D3 服务端做可见性闸，前端做凭据闸；凭据缺失落到应用中心而非对话

**决策**：`resolveForUser` 在算完 `layout` 后，检查落点是否在被收窄的 `nav` 里、`/boards/<line>` 是否在适配器注册表里；不满足即回落 `/chat`（**服务端回落**，不是前端）。凭据闸留在前端 `boardAvailable()`。

**理由**：服务端在同一函数内同时拥有 `layout` 与 `landing`，是唯一能保证「落点 ⊆ 可见集」的地方；把它放前端意味着每个入口都要重复一次这个判断。凭据态在另一端：服务端读 `/api/connections` 需要一次网络往返且要复刻 `BOARD_CREDENTIAL` 的线→凭据映射——那是把 `appCatalog.ts` 的常量抄到服务端，第二个事实源。前端已经持有连接投影与 `boardAvailable()`，直接复用零成本。

**凭据缺口的落点选了 `/apps` 而不是 `/chat`**：应用中心恰是「去连接」动作所在的页面，所以用户落在那里既看得见该做什么，又能一步进入他角色想要的那块板；落 chat 等于把该角色最需要的东西藏起来，这个功能就白做了。板开关关闭时则回落 `/chat`（一个连看板都不提供的部署，应用中心也不该冒充连接入口）。这两个分支都在 `web/src/lib/landing.ts` 的纯函数里，有单测。

**代价**：服务端回落是权威的，前端回落是软的（读不到连接状态时按未连接处理），两者不会互相覆盖：前端只会把**服务端允许的落点**再降级，永不升级。

### D4 网关短路条件必须把落点算进「非空」

**决策**：`headerValue()` 的 `isFactoryDefault && !rolePresets.length && !hidden.length` 短路扩为「且无任何落点配置」。

**理由**：这是本仓已经踩过的双面漂移型缺陷（部署层只配了一个字段 → 网关认定文档为空 → 不盖章 → cell 读自己的空 store → 字段静默失效，且**没有任何错误**）。只有落点配置的部署恰好是最常见的第一种用法（「我只想让律师落在看板上」），不修等于该功能在托管环境里默认不工作。

**老 cell 兼容**：头新增键是 additive，老 cell 的 `deploymentLayer` 不读它们，自然回落 `/chat`——符合 spec 里「老 cell 忽略新键」的场景。

### D5 前端落点判定放在 `loadAppConfig()` 之后的路由解析里，不引入记忆

**决策**：`/` 与 `*` 两条路由由一个新组件读 `useAppConfig().landing` + 连接投影后 `Navigate`；不做「上次访问」、不写 localStorage。

**理由**：`main.tsx` 已保证 config 在首帧前就绪，`Navigate` 的 replace 语义不会污染历史（这是 `fix-line-boards-ux` 用血换来的规则：页签切换不得压历史栈）。加 localStorage 记忆会与角色默认矛盾——角色变了但记忆还在，用户会奇怪「为什么我换了角色首屏没变」；这类矛盾没有可见的复位入口。

**备选**：(a) 在 `Sidebar` 里对 active tab 做特殊处理——放过，路由才是真相，侧边栏只读路由。(b) 服务端 302 重定向 `/` —— 托管态要先过网关代理，把导航决策塞进 HTTP 层会让 SPA 的深链语义分叉，弃。

### D6 三条 ready recipe 各自声明落点，admin 仍被豁免

**决策**：`legal → /boards/lex`，`economic`/`stock → /boards/wire`，`screenplay`/`paper`/`technical` 无 recipe（本来就不 ready，不受影响）。admin 的角色层豁免扩展到落点。

**理由**：把「角色差异」放进 recipe 是这套机制存在的理由；如果三条 recipe 还是同值，这个 change 就只是加了一个部署开关。admin 豁免的理由与可见性一致：管理员的工作面是运维，不该被业务角色的首屏劫持。

**风险点**：`economic`/`stock` 落柏讯看板要求 `line-wire-customer` 凭据已连接，新用户大概率未连接 → 实际会回落到 chat。这不是缺陷（D3 的静默回落就是为它设计的），但意味着**感观收益取决于凭据连接率**。已在 spec 里把「连接后下一次进入即落在看板」写成场景，避免有人把它当回归。

## Risks / Trade-offs

- **`app-navigation` 的「初次加载激活 Chat」与本次直接矛盾** → 已在同一份 MODIFIED 块里改写为「激活落点面，无落点时 Chat」，并保留该需求原有的 19 条场景（strict 校验会拦住任何遗漏，已过）。
- **`/boards/:line` 落点 + `LINE_BOARDS_ENABLED=0` 的部署** → 服务端适配器注册表与部署开关是两个事实：适配器在、开关关时看板 404。落点闸必须同时看开关（`lineBoardsEnabled()`），否则会落到一块 404 页。**实现时这是最容易漏的一条**，任务里单列。
- **管理员写入非法落点导致全部署首屏错乱** → 写入时校验 + 空值即回落 `/chat`；非法值拒绝整份预设（不同于容器 slug 的宽容忽略），因为落点错了是**每个人**都错。
- **recipe 的落点是静态数据，写错了要到运行时才暴露** → recipe 由单元测试枚举 ready 角色逐个校验形态（spec 场景已要求），把错误挡在 CI。
- **感知收益依赖凭据连接率** → 接受。静默回落保证最坏情况不比今天差。
- **落点与「最近访问」的期待错位** → 明确 Non-goal，且用户回到 `/chat` 后正常使用不会感到被劫持（落点只在 `/` 与未匹配路径生效，任何显式导航都不被覆盖）。

## Migration Plan

1. 代码面全部 additive：无库迁移、无新表、无依赖。
2. 部署顺序无要求（老前端 + 新服务端：前端不读 `landing` 字段，落 `/chat`；新前端 + 老服务端：`landing` 为 `null`，落 `/chat`）。
3. 上线后**默认零变化**（工厂预设不声明落点）。启用 = 管理员在「工作面布局」里设默认落点或按角色设落点，或设 `LAYOUT_DEFAULT_LANDING` / `LAYOUT_ROLE_LANDINGS`，或由 recipe 生效（recipe 落点随代码上线即生效——这是唯一「上线即变行为」的路径，若本次不希望立刻改变 legal/economic/stock 用户的首屏，把 recipe 的 landing 留空，先只上机制）。
4. 回滚 = 清掉落点配置（回 `/chat`）或回退镜像；不需要数据回滚。

## Open Questions

（无。会影响 spec/方案/任务分解的未知都已在上面定掉；剩余的可延后项是「用户级落点覆盖」与「欢迎页提示词通道」，两者都已列为 Non-goal 并各自指向后续 change。）
