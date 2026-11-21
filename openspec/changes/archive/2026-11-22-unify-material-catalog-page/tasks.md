# Tasks

## 1. 目录页（新视图）

- [x] 1.1 `CatalogView.tsx` 六页签 + 搜索 + 计数；实测页签带数字：智能体141 / 技能108 / MCP 28 / 分身27 / 数据锚483。
- [x] 1.2 按页签懒加载：选中某物种只请求它自己的端点，「全部」只读 `counts.json` 不拉全量。**待生产复核**：本地无数据源，无法观察请求差异（任务 5.3 补）。
- [x] 1.3 深度视图复用 `ServerDepth`（改为导出），返回时页签不变；技能卡的深度暂以提示替代（避免复制第二套实现）。**卡片可见性待生产验证**。
- [x] 1.4 失败态与「源未接入」分离：`mapResponse` 返回 `sourceAbsent`，facade/anchor 端点显式报 `source_absent:true` 时说「数据源还没有接入本部署」，其余情况才说「暂时没有条目」；mcp-catalog 不带该标记故不猜。14 条测试钉住。
- [x] 1.5 数据锚 483 条按 60/页分页（`PAGE_SIZE`），不会一条页签撑到上万像素。**待生产验证高度**。

## 2. 路由与导航

- [x] 2.1 `#/catalog` 路由就绪。
- [x] 2.2 `#/mcp` 重定向到 `#/catalog` 且 `hashSpecies()` 预选 MCP 页签。
- [x] 2.3 导航标签改「素材目录」（五语，`facetShell.entries.catalog`）；parity 绿（4027 键）。

## 3. 入口页瘦身

- [x] 3.1 入口页移除画廊，改为计数入口块 + 「打开素材目录」。实测 `entry-audience` **32,606px → 2,206px**。
- [x] 3.2 入口页不再依赖任何素材请求（预览块只是静态标签 + 链接）。
- [x] 3.3 `gallery-model.ts` 保留，其测试仍绿。

## 4. i18n

- [x] 4.1 导航键与 `catalog.*` 命名空间写入五语；`check-locales.js` 绿。
- [x] 4.2 抽查 `catalog.title`/`catalog.lead`/`catalog.empty` 等键五语非空且各不相同。

## 5. 浏览器实测（这一项必须在真浏览器里做）

- [x] 5.1 入口页生产实测：画廊已移除（`galleryGone: true`），六段全在，`entry-audience` 在 **2,208px**（2.7 个视口内，改前 32,606px）。截图眼见。
- [x] 5.2 目录页生产实测：MCP 页签 **28 张卡**，`1px / 8px / 16px` 边框圆角内边距、四列网格、28 个深度入口；点进深度视图看到端点与工具面，**返回后 28 张卡且 MCP 页签仍选中**（`aria-selected: true`）。截图眼见。
- [x] 5.3 网络请求实测（页面内 fetch 拦截，逐个页签清空计数）：
      · `mcp` → 只请求 `/api/mcp-catalog` → 28 卡
      · `skill` → 只请求 `/api/skills-catalog` → 60 卡（108 的第 1 页）
      · `pack` → 只请求 `/api/marketplace/marketplace.json` → 60 卡（141 的第 1 页）
      **一次只拉一个端点**，分页生效。

## 6. 出片与验收

- [x] 6.1 出片（公开仓免费线）→ 镜像 `sha-f6afb0e` 已滚上产。preflight 的教训已沿用：产物验**字符串字面量**（`catalog-card-`、`catalog-view` 等），不验符号名。
- [x] 6.2 公网实测：`#/catalog` 六页签、MCP 28 卡带样式、深度视图能进能回、`AI 分身 0` 如实（萬星公开面当前为 0，非本站缺陷）。

## Workflow follow-up

- 归档前 `openspec validate` + `openspec sync`（两份 delta 合入主 spec）。
- `#/packs` 与目录页「智能体」页签的重叠，记在 proposal 的已知风险里，留后续单独裁定。
