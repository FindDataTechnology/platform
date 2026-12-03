# Proposal

## Why

壹座里有几项功能本质上是「平台内建」：知识库、永忆（记忆）、智语（萬星·智语房间）。它们今天的入口都硬编码在两处——`web/src/App.tsx` 的 `<Route>` 和 `packages/core/src/lib/surfaces.ts` 的 `NAV_SURFACES` 常量——而且实现体是平台进程内模块。用户要的方向明确：**这些功能应当以 pack 的形式在壹座里展示、可装可卸，而不是绑死在平台导航里**，但口径限定为「入口/展示 pack 化」——数据归属与后端服务不动。

这在今天做不到，原因不是「没有 pack 机制」（pack 机制很成熟，30+ spec），而是**入口没有 pack 声明这条路**：

1. **`NAV_SURFACES` 是编译期常量。** `web/src/components/Sidebar.tsx` 与 `CommandPalette.tsx` 静态 `import { registryFor } from "@platform/core"`，`registryFor("nav")` 直接读 `SURFACE_REGISTRY.nav`。一个 pack 安装后无法让自己的入口出现在 nav 里——没有「声明 → 合并进 nav」的解析路径。
2. **内置功能页不认 pack。** `/knowledge` 路由在 `App.tsx:496` 硬指向 `DocumentsPage`，与「有没有装知识库 pack」无关。装了或没装，页面都在、都长得一样。
3. **反向也一样：没有声明，就没法「卸」。** 用户想「可装可卸」要的是：不装知识库 pack 时，nav 里没有它、路由不挂载；装了才出现。今天这个开关不存在。

三项功能的绑定深度不同（知识库后端已抽成 `fd-knowledge` 包、永忆是外包代理、智语是整块 `gateway/zhiyu/` 子系统），但**「入口从硬编改 pack 声明驱动」这一层对三者是同一件事**——先把这一层做出来，三项都能接。

## What Changes

- **pack manifest 增加一个 `surfaces` 声明段。** 一个 pack 可以声明它提供的入口面：`slug`（沿用既有公开 slug，如 `knowledge`）、`container`（`nav`/`settings`/`agentsTabs`，首批只做 `nav`）、`i18nKey`、`glyph`、`route`（前端路由挂载点）、`requires`（该面依赖的许可/能力，如 `documentsEnabled`）。声明是**数据**，不含实现体——实现体仍由宿主提供（知识库后端还是 `fd-knowledge` 包）。
- **nav 解析从「常量」改「保留面 + 声明面」合并。** `surfaces.ts` 拆成两层：`RESERVED_SURFACES`（平台内核面，不可被 pack 增删，如 inbox/chat/settings）与「由已安装 pack 的 `surfaces` 声明派生的面」。`registryFor("nav")` 返回合并结果。这是本 change 的核心 seam——它让「pack 装了就出现在 nav」成为可能，同时 `NAV_SURFACES` 的既有条目语义、顺序、别名、谓词全部保留（保留面 = 今天的清单，行为逐字节不变）。
- **内置功能页改「有声明才挂载」。** `App.tsx` 里把知识库路由从「无条件 `<Route>`」改成「若存在声明 `slug=knowledge` 的已装 pack，则挂载该路由；否则不挂载」。
- **首切：知识库做成自举 pack。** 出一个 `packs/knowledge/` 的 manifest，`surfaces` 段声明 `slug=knowledge`，`route=/knowledge`，后端仍指向 `fd-knowledge`（不搬实现）。装上它 → nav 出现知识库、`/knowledge` 可进；卸掉 → 两者消失。这就是「一系列 packs 在壹座展示」的第一个可验收样本。
- **第二切候选：渠道（channels）**——它已是「半 pack 化」（`server/bots/adapter.js` 每平台 adapter 注册表、`BotsPage.tsx` 自述「加 adapter 不需改 UI」、`generic-bot-types` 已有 pack 引用机制），只差 nav 入口声明化，与知识库同一 seam、阻力最低。可作为首切验收后的第二个接入样本（本 change 至少让 seam 能接它，是否本 change 落地视实现进度）。
- **「可装可卸」是显示态契约，不是生命周期契约。** 卸载只撤入口与路由挂载，**不停后端服务、不删数据**——与既有 `console` 先例一致（console 是纯投影声明），也与「MCP 配置卸载不撤」一致。知识库后端由 `server.js:358 registerKnowledgeRoutes(ctx)` 启动时无条件接线，卸载 pack 后仍在进程内跑，这是预期行为。实现方与验收方 MUST NOT 期待「卸了入口后端会停」。
- **声明面派生自既有 `installed_packs`。** 「当前有哪些声明面」从 `installed_packs`（per-cell SQLite，存 manifest 全文）各行的 `surfaces` 段派生，不新建「声明面」表、不另存清单（避免与 manifest 漂移）。
- **未装时的诚实回退。** 若某部署把知识库彻底 pack 化（不在保留面），则 `/knowledge` 不在 nav、访问走既有 404/redirect 语义；不制造「入口消失但路由幽灵存在」的不一致。

非目标（划清边界）：不搬数据（永忆内容仍归用户根、知识库表仍在 `fd-knowledge`/平台，遵守 `fleet-platform-positioning` 的「读者包只声明 schema/绑定、不带内容」）；**不停后端**（显示态契约，见上）；不改永忆/智语的实现体（它们后续按同一 seam 接，不在本 change）；不做 settings/agentsTabs 容器的 pack 声明（首批只 nav）；不做「pack 携带常驻服务」——那需要打破 `mcpServers` 禁 command 与平台表归属两层约束，是更远的独立议题。

## Capabilities

### New Capabilities

- `pack-declared-builtin-surfaces`：pack 可通过 manifest `surfaces` 段声明它提供的入口面；宿主把「保留面 + 已安装 pack 的声明面」合并解析成 nav/路由；入口的挂载与卸载跟随 pack 的安装态；实现体（后端服务/数据）不随入口移动。

### Modified Capabilities

- `supply-catalog` / pack manifest 校验：`lib/pack-manifest.js` 的 schema 增加 `surfaces` 段（slug 必须在既有公开 slug 集内、container 必须在枚举内、route 必须唯一），未知键在 section 内点名拒绝（沿用现有 section 严校验风格）。

## Impact

- `packages/core/src/lib/surfaces.ts`：拆 `RESERVED_SURFACES` + 声明面派生；`registryFor` 合并；`SurfacePredicates` 增 `requires` 解析。
- `lib/pack-manifest.js`：manifest schema 增 `surfaces` 段校验。
- `web/src/App.tsx`：知识库路由改条件挂载（按已装 pack 的声明）。
- `server/routes/packs.js` / `pack-store.js`：安装/卸载时重算「已声明面」集合并透出给前端（或前端从已装 pack 列表自算）。
- `packs/knowledge/manifest.json`：新增自举 pack。
- 测试：`packages/core` 增「保留面不被 pack 增删」「声明面装上出现、卸下消失」「slug/route 冲突被拒」的单元臂；web e2e 一条「装 knowledge pack → nav 有知识库 → 卸 → 无」。
- 不在本 change 内：永忆/智语的实现体接入（后续 change）、settings/agentsTabs 容器、pack 携带常驻服务。
