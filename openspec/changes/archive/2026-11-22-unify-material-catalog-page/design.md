# Design

## Context

动机见 proposal.md「Why」。这里只记约束（2026-11-22 实测）：

- 入口页当前 `documentElement.scrollHeight` 与视口同高（813px），因为滚动容器在内部；
  但 `entry-mechanism` 的 `getBoundingClientRect().top` 是 **31,182px**，`entry-audience`
  32,606px——画廊单块 **30,352px**（760–822 张卡，4 列，12px 间距）。
- 五个目录端点全部在 facet 进程内：
  `/api/marketplace/marketplace.json`(141) · `/api/mcp-catalog`(28) ·
  `/api/skills-catalog`(108) · `/api/facades-catalog`(62) · `/api/data-anchors-catalog`(483)。
  **不是外部依赖**——facet 挂了整站都挂，所以「API 慢就降级」这个顾虑不成立。
- 深度视图只存在 `#/mcp`（`/api/mcp-catalog/{name}`，工具面/许可证/档位），
  画廊只有卡片链接。
- `#/mcp` 仅被 `App.tsx` 引用（路由 + 导航 + 视图标题），无外部链接依赖。
- 画廊的 `mergeMaterials` / `filterMaterials` 是纯函数，已拆在 `gallery-model.ts`。

## Goals / Non-Goals

**Goals:**

- 一个目录页承载六物种，按页签一次只拉一个端点。
- 入口页回落到约 1,600px，叙事全部可达。
- 深度视图不丢（它是 `#/mcp` 唯一不可让的能力）。
- 旧地址 `#/mcp` 不失效。

**Non-Goals:**

- 不动 `#/packs`（智能体市场，带详情与订阅流程）。它与目录页「智能体」页签的重叠
  记在 proposal 的已知风险里，留待单独裁定。
- 不动导出链、机器面、三个兼容门。
- 不重写深度视图本身（`McpCatalog` 的 `ServerDepth` / `SkillsSection` 原样搬用）。

## Decisions

### D1 目录页以端点为准，不读导出快照

**决定**：列表按物种打各自的 API，不读 `generated/catalog.json`。

**为什么不是「快照为底座」**：我一开始倾向快照（离线可用、降级语义现成），核实后
改判——只有**无网络访客**才需要，而这类访客在这里不存在。真正的差别是
**可见性**：静态快照里只有公开项，API 按身份返回该用户可见的项。目录页本就该
按身份给内容，所以端点是对的。

**被否**：快照底座 + 按需深度。它会让登录用户看不到自己有权限的条目。

### D2 「全部」页签只汇总，不拉全量

**决定**：全部页签展示六类计数与前几条预览，点进页签才拉那一个端点。

**为什么这是硬要求**：1000+ 条一次渲染正是这次要修的病。把它写进 spec
（`facet-platform` 的「material catalog is one page」），而不是当实现细节。

### D3 深度视图跟着卡片走，不跟着页面走

**决定**：mcp / 技能卡片可点进深度视图，切页签返回时回到同一页签。
其余三物种（pack / facade / data-anchor）的卡片链到各自既有地址。

**为什么**：深度视图是 MCP 唯一的不可让能力；而 pack 的详情/订阅在 `#/packs`，
目录页不该复制它——目录页是**找东西**的地方，不是**交易**的地方。

### D4 `#/mcp` 重定向而非 404

**决定**：`viewFromHash` 里 `#/mcp` 映射到 `#/catalog` 且预选 MCP 页签。

**理由**：外部可能已有书签/文档引用。代价一行，收益是不断任何人的地址。

### D5 画廊组件保留，但不在入口页渲染

**决定**：`MaterialGallery.tsx` 的纯函数（`gallery-model.ts`）被目录页复用；
组件本身是否保留取决于目录页是否还需要那套 UI。入口页只留一个**计数预览块**
（六物种各一个数 + 「查看全部」入口），不嵌入列表。

### D6 入口页高度作为可判红的要求

**决定**：`facet-platform` 新增「entry page's height is bounded」，判据是
「inventory 增长时入口页高度不变」。

**为什么值得立成要求**：这次的问题是**没有任何判据看着页面高度**。812px 视口里
32,600px 的页面，所有 DOM/接口/locale 闸都绿。写进 spec，下一人才会验。

## Risks / Trade-offs

- **首屏多一次往返**：从「读静态文件」变成「打一个 API」。→ 目录页才需要，
  入口页不再要任何素材数据（预览块可用一个轻量计数端点或首个端点）。
- **六物种的卡片字段不一致**：pack 有 tags/作者，mcp 有端点/工具数，facade 有
  部署状态。→ 目录页用一个最小公共形状（名称/徽标/描述/链接）+ 物种特有字段
  按需显示，不强行统一。
- **`#/packs` 与目录页「智能体」页签重叠**：两个地方都列 141 个 pack。→ 本次
  不解决，但要在目录页的智能体页签上明确指向 `#/packs`（「订阅与详情在智能体市场」），
  避免用户以为两处是两份不同的东西。
- **`data-anchor` 483 条**是最大的一个页签。→ 它自身需要分页或虚拟滚动；
  若一条页签就能撑到 10,000px，那与本变更的初衷相悖。任务里要验这一条。

## Migration Plan

1. 新建 `CatalogView.tsx`（六页签 + 懒加载 + 深度视图复用）。
2. `App.tsx`：路由 `#/catalog`、`#/mcp` 重定向、导航改名。
3. `EntryView.tsx`：移画廊，换成计数预览块。
4. i18n：`facetShell.entries.mcp` → 素材目录（五语）；`entryGallery.*` 迁入
   `catalog.*`。
5. 出片 → preflight → 真机（含截图：入口页高度、目录页一次只拉一个端点）。

**回滚**：镜像回上一 tag。无数据迁移，无 schema 变更。

## Open Questions

（无）
