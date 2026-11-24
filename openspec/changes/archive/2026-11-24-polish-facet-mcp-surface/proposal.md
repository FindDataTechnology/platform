# Proposal

## Why

谦面的 MCP 面已经能列出 30 台服务器和 705 个工具，但读者做不成三件事：**判断一台服务器值不值得点开**（卡片只有名字和一句摘要，`toolCount` 与 `whenToUse` 明明已随列表载荷下发却被丢弃）、**在一个大工具面里穿行**（`fd-daas-mcp` 161 个工具、`wire-ops-mcp` 33 个工具挤成一块，只有过滤框没有跳转）、**按自己知道的名字找工具**（搜「告警」在卡片列表 0 结果，因为服务器层文案没有这个词——必须先猜到它在 `fd-daas-mcp` 里）。此外技能卡片的深度入口是一句「请到生态技能页签查看」的死胡同，而目录 spec 写明「声明了深度却到不了」的物种不算完整。

这是展示层的收口：数据面（30 条 spine 条目、705 条工具快照、23 条人工注释）已经全在，缺的是把它们排成读者能判断、能穿行、能搜到的形状。

## What Changes

- **卡片可判断**：MCP 卡显示工具总数（`toolCount`，已下发）、`whenToUse` 一句（已下发）、以及由工具名派生的组数；三者缺一就不显示该项，不编造。零、一、多个工具的三张卡必须长得不一样。
- **深度视图可穿行**：工具面顶部加「跳到某组」锚点条（组名 + 条数，点击滚到该组），与既有过滤框、折叠摘要并列；工具面本身不变。
- **跨服务工具搜索**：新增只读端点 `GET /api/mcp-catalog/tools?q=&locale=`，在服务端已持有的工具快照里检索（工具名 / 注释名 / 注释摘要 / 原文描述），返回 `{server, tool, name, summary}` 列表，按可见性过滤；目录页 MCP 页签的搜索框在物种条目无命中时回落到它；点结果直接打开该服务器的深度视图并把过滤框填成该工具名。
- **技能深度不再是死胡同**：技能卡片点开显示该技能自己的详情面板（描述全文、来源仓库、作者、版本、标签、许可），数据全部取自已加载的列表载荷，不新增请求，不依赖当前 503 的技能内容端点。
- **删除已悬空的组件**：`facet/web/src/McpCatalog.tsx` 中不再被任何路由挂载的 `McpCatalog()` 外壳、`ServersSection`、`SkillsSection` 及其专属文案（"平台基建 vs 包内容" 叙述）删除；只保留 `ServerDepth`（目录页与其共用）。同一物种不得存在第二个浏览面。

## Capabilities

### New Capabilities

（无。全部是对既有 `facet-platform` 需求的收紧。）

### Modified Capabilities

- `facet-platform`: **「MCP catalog cards on the facet surface」** — 卡片 SHALL 承载工具总数与「何时使用」；深度视图 SHALL 提供按组的跳转导航；新增跨服务工具检索面（同一可见性规则、只读、随 locale 现取）。原文要求的「卡片载荷不含工具面」保持不变——检索走独立端点，卡片仍不携带工具列表。
- `facet-platform`: **「The material catalog is one page, loaded one species at a time」** — 声明深度视图的物种 SHALL 能从卡片进入该深度；技能物种当前只给一句指路语，SHALL 改为在该页内打开技能详情面板。

## Impact

- **代码**：`facet/web/src/catalog-model.ts`（卡片携带 `toolCount` / `whenToUse` / 组数）、`facet/web/src/CatalogView.tsx`（卡片渲染、技能深度面板、搜索回落）、`facet/web/src/McpCatalog.tsx`（删外壳与两段列表，`ServerDepth` 加锚点条与外部预填过滤）、`facet/mcp-catalog.js`（新增 `GET /api/mcp-catalog/tools`）、`web/src/locales/*/common.json` × 5（新增卡片/锚点/检索/技能面板文案，删除悬空文案键）。
- **数据面**：无改动。`toolCount`、`annotation.whenToUse`、`toolDetails` 均已在列表/深度载荷里，不新增抓取、不写 spine。
- **测试**：`scripts/test-mcp-depth-tools.mjs`（新增卡片摘要与检索匹配的纯函数用例）、`e2e/facet-shell.spec.js`（卡片区分度、跳转锚点、跨服务检索命中、技能深度可到达）。
- **不在本变更内**（如实记下）：7 台服务器无人工注释、695 个工具无 `whenToUse`、28 台无许可证——那是 `supply-annotations` 的内容工作；本变更只保证缺失时如实显示「未标注」而不编造。
