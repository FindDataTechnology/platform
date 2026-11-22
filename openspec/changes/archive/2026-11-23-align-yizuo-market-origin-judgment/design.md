# Design

## Context

见 proposal「Why」。实测约束（2026-11-22，全仓 grep 排除 node_modules/dist）：

- 六处按 `origin` 判断：`server/pack-author.js:76`、`McpServerForm.tsx:68`、`McpServerForm.tsx:123`、`McpMarketCard.tsx:38`、`SkillMarketCard.tsx:37`、`PackDraftsView.tsx:386`。
- `registry-bridge.js:67` 已有 `MARKET_ORIGINS = new Set(["registry", "facet-catalog"])` 与 `isMarketInstallableEntry`，服务端安装路径已用它。
- `extension-store.js` 的 `getMarketCatalog()` **不按 origin 过滤**；过滤发生在调用点（`pack-author.js`）。
- `@platform/core` 的 `MarketMcpServer.origin` 类型存在（`"bundled" | "registry" | ...`），但 core 里没有来源判据。
- 服务端对市场条目的行为已正确：丢弃提交的 headers、改存 `credentialRef`；未连凭据回 409。

## Goals / Non-Goals

**Goals**

- 同一概念只有一个判据，前后端不再各写各的。
- `facet-catalog` 来源的条目在 壹座 的每个面上与 `registry` 完全等价。
- 用户不再被要求做服务端会丢弃的操作。

**Non-Goals**

- 不改服务端的安装/鉴权/凭据解析行为（已正确）。
- 不改目录页（谦面）侧的任何东西。
- 不引入第三类市场来源。

## Decisions

### D1 判据放 `@platform/core`，服务端与前端共用

**决定**：在 `packages/core` 里定义 `MARKET_ORIGINS` 与 `isMarketOrigin(origin)`，`registry-bridge.js` 改为从 core 导入（保持 `isMarketInstallableEntry` 作为服务端的具名出口）。

**为什么**：core 是唯一被两侧同时依赖的层。放在服务端文件里，前端够不着，于是各处手写——这正是漂移的机制。放在前端，服务端够不着。放 core 是唯一能让「同一判据」成为结构事实的位置。

**被否**：前端各写 `origin === "registry" || origin === "facet-catalog"`。六处就是六个漂移点，且下次加第三个来源要改六处。

### D2 `bundled` 不是市场来源

**决定**：判据只认 `registry` 与 `facet-catalog`；`bundled`（应用自带的 stdio 起步三件套）不算。

**为什么**：`pack-author.js:76` 现在的写法是 `origin === "registry" || origin === "bundled"`，比其它五处多认一个。这个差别是**故意的**（作者可以引用自带起步工具），但它与「市场来源」是两个问题。D1 的判据只回答「来自市场吗」；`pack-author` 需要的是「作者可引用吗」＝ 市场来源 ∪ bundled。两者要在代码里显式叠加，而不是把 `bundled` 塞进 `MARKET_ORIGINS`（那会让安装表单把自带工具也当成市场条目，去要凭据）。

### D3 表单对任何市场来源条目不索要密钥

**决定**：`isRegistrySetup` 改名为 `isMarketSetup`，判据换成 D1 的。为真时：不渲染 header 输入框，不把 headers 计入「是否可提交」，提交时只发 `{ url }`。

**为什么**：服务端对市场条目一律丢弃提交的 headers 并改存 `credentialRef`。让用户填一个必被丢弃的框是纯粹的误导——尤其它提示的是 `Bearer <your_token>`，用户会真的去粘一个 JWT。

**代价**：`bundled` 与手填条目仍走原来的表单（它们确实需要用户提供值）。这条边界由 D2 判据保住。

## Risks / Trade-offs

- **判错会让工具列表变多或变少**。→ 测试覆盖三个方向：`registry` 算、`facet-catalog` 算、`bundled` 不算（在「是不是市场来源」这个问题上）；并加一条「`pack-author` 的可见集合 = 市场来源 ∪ bundled」。
- **前后端判据若再次分叉，症状会很隐蔽**（工具悄悄消失）。→ 把 core 作为唯一导入源，前端不准出现 `origin === "registry"` 字面量；用一条源码级测试扫描并钉住。
- **徽标文案**：中文「市场」/ 英文 "Market"。若之后要区分「来自 registry」与「来自目录」，那是另一个变更，不在本范围。

## Migration Plan

纯前端 + 一处服务端过滤 + core 新增判据。无数据变更、无 schema 变更。回滚 = 回镜像。

## Open Questions

（无）
