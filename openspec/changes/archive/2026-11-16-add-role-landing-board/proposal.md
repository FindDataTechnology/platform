## Why

壹座今天对**所有人**的首次落点是同一个 `/chat`，而布局链只能收窄「看得见哪些面」，说不出
「这个人该从哪一页开始」。业务角色因此是空转的：`legal` / `stock` / `economic` 三条 recipe 的
`layoutPreset` 全是 `simple`，三个角色解析出的布局与首屏完全一致——角色被采集了、被持久化了、
驱动了导航收窄，却没有驱动用户最先看到的那一屏。

与此同时线看板（`/boards/:line`）已经为四条线提供了真实数据面，却只能从应用中心卡片进入，
且要求该线凭据已连接。让一个律师落在这块板上，是这套系统现在就能做到、却完全没做的事。

## What Changes

- **布局预设获得 `landing` 字段**（`LayoutPreset` v1 → 加字段，不改版本号，存量预设逐字节继续有效）：
  一个应用内路径，解析出的「这个人从哪一页开始」。缺省 = `/chat`，与今天完全一致。
- **解析改为「最具体者胜」而非「逐层收窄」**：可见性链条里没有任何一层能重新揭示被上层隐藏的面，
  但落点是**一次选择**而不是一次裁剪，所以按 `用户 → 角色 → recipe → 部署 → /chat` 取第一个有值者。
  这个与既有链条相反的方向必须写进 spec，否则下一个改这块的人一定会按收窄去实现。
- **recipe 承担角色差异**：三条 ready recipe 各自声明落点（法律→识律看板、数据类→柏讯看板、
  其余→对话），并保留「无 recipe 的角色回落到部署默认」的既有语义。
- **两道闸**：落点必须在该用户**解析后可见**的面里（服务端，同一函数内两个事实都在手）；看板落点
  还必须**凭据已连接**（客户端，复用既有 `boardAvailable()`），不满足即回落 `/chat`——
  把用户扔进「未连接」卡片比扔进对话更糟。
- **管理员可写**：`/api/layout/config` 与部署层新增 `defaultLanding` / `roleLandings`，
  环境变量 `LAYOUT_DEFAULT_LANDING` / `LAYOUT_ROLE_LANDINGS` 同行；网关的签署头
  `x-forwarded-layout` 同步携带，托管 cell 才不会静默丢失。
- **不做**：用户级「我的首页」（`WorkbenchPanel` 微调面是它的自然归宿，另案）；修复欢迎页
  失效的 pack 提示词通道（`PACK_GUIDES` 已是空壳、`recipe.prompts` 建了从没被消费——属
  `chat-welcome-state`）；「记住上次访问」；新建看板/块 DSL（`board-adapters` 与
  `console-blocks-spec` 已经把块泛化过了）。

全部缺省时 = `/chat` = 今天的行为，逐字节一致。

## Capabilities

### New Capabilities

（无。落点是布局链的延伸，不是一套新面；新建一个能力等于制造第二个事实源。）

### Modified Capabilities

- `layout-configuration`: 预设 schema 增加 `landing`，解析增加「最具体者胜」的落点优先级与可见性闸，部署管理面与 env 面增加落点字段。
- `app-navigation`: 「初次加载激活对话页签」改为「激活解析出的落点面，无落点时对话」，且落点不得让未解析通过的页面成为首屏。
- `intent-onboarding`: recipe 增加落点声明；记录 `recipe.prompts` 是建了但从未被消费的死字段（本变更不修，仅登记）。
- `line-boards`: 看板可以作为落点；凭据未连接时不得作为落点，须回落到对话面。

## Impact

- **Code**：
  - `packages/core/src/lib/surfaces.ts`（`LayoutPreset.landing`、`validatePreset` 的路径校验、`resolveLayout` 返回落点）
  - `packages/core/src/lib/recipes.ts`（`RoleRecipe.landing` + 三条 recipe 的值）
  - `server/layout.js`（`recipeLandingFor`、`resolveForUser` 返回 `{ layout, landing }`、`validateLayoutConfig` / `mergeLayoutConfig` / `deploymentLayer` / env 解析）
  - `gateway/layout.js`（存储字段 + **`headerValue()` 的空文档短路必须把落点算进去**，否则托管部署静默丢字段）
  - `server/routes/misc.js`（`/api/config` 增加 `landing`）
  - `web/src/hooks/useAppConfig.ts`（`AppConfig.landing`）
  - `web/src/App.tsx` + 一个新的落点解析组件（`/` 与未匹配路径）
  - `web/src/components/settings/LayoutSection.tsx`（管理员落点选择器）
  - 五语 locale（`settings.layout.landing*`）
- **APIs**：`GET /api/config` 新增 `landing: string | null`（additive，缺省读作 null）；`GET/PUT /api/layout/config` 新增两个字段（additive）；`x-forwarded-layout` 头新增两个键（additive，老 cell 忽略）。
- **数据**：仅部署层配置文档新增可空字段，无库迁移、无新表。
- **依赖**：无新增。
- **Non-goals**：不动 `resolveContainer` 的收窄语义（落点不走收窄）；不改线看板适配器与块契约；不给落点加用户级覆盖；不引入「上次访问」记忆；不修欢迎页提示词通道。
