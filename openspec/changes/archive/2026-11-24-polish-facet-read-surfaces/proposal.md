# Proposal

## Why

谦面的四个读面（入口 `#/`、市场 `#/packs`、目录 `#/catalog`、详情 `#/packs/<id>`）在真实数据上量过一遍，问题不是「不够好看」，是三条结构性缺口，每条都有实测数字：

1. **目录的 pack 卡片显示的是包 id。** `catalog-model.ts` 给 pack 物种配的端点是 `/api/marketplace/marketplace.json`（Claude 插件格式，`name` 字段就是包 id）。于是目录页 142 张卡的标题全是 `O30LA92kq1D5uuNIBGKsZQ`，描述恒中文（en 页面也是），而同一个包在市场页有 promise / outcomes / identity / audience / examples 五项 v2 显示字段——刚回填的这批内容在这条面上完全没被用上。facade 与 data-anchor 两物种同病：投影里 `annotation.human{zh,en,es,fr,ja}` 五语齐备，目录只读了顶层 `annotation.name`，于是显示名永远是中文、annotation 里的名字反而是空的。

2. **移动端三个页面全部横向溢出。** 视口 390 时 `main` 的 scrollWidth：`#/packs` 529、`#/catalog` 1196、`#/` 600。共因只有一个——网格写了 `sm:grid-cols-N` 却没写基础 `grid-cols-1`，隐式列按 min-content 撑开，而卡片 min-content 最高到 505px。往页面注入一条 `grid-template-columns: minmax(0,1fr)` 做对照实验，三页立刻回到 390/390/390：一处修全部。目录那条是上一轮预览块引入的回归（隐藏预览 `<ul>` 后立刻恢复 390）。

3. **市场只给 50 条，且不说自己截断了。** 服务端 142 条，客户端不传 pageSize，默认 50；页面全文没有「142」，没有翻页，滚到底不发任何 `page=` 请求。线级 chip 的计数合计 120 ≠ 142：22 个包（13 个 facade、3 个 assistant、2 个 company 等）不属于任何线，按线筛选永远找不到，只能在「All」下撞运气。点「Base · Agent Teams 52」，服务端回 `total: 52` 但只渲染 50——连 chip 自己报的数都够不着。

顺带量到的三处：桌面 1440 上 49/50 张卡的标题被徽章挤到只剩 69px（徽章隐藏后 142px，正好完整）；详情页 6324px / 7 屏、正文 110 字符每行、标题层级 H1 直跳 H4、锚点栏不吸顶；zh 页面的目录预览里 pack/skill 是英文句子（`previewBlurb` 固定先取 `human.en`），而 mcp/facade 是中文，同一张卡两种语言。

## What Changes

- **目录 pack 物种改读 `/api/packs` 的 display 投影**：标题取 `name`、摘要取 `display.promise`、角标取 `display.outcomes` 首条与 line label。142 张卡不再以包 id 作标题，en 页面出英文。服务端 `pageSize` 上限 100，pack 物种按两页取满 142。
- **目录所有物种按当前 locale 取显示文案**：facade / data-anchor 读 `annotation.human[locale]`（五语已齐），mcp / skill 保持既有 annotation 优先，pack 走 display。`CatalogItem` 增加 locale 入参，纯函数可测。
- **基础布局补齐**：所有网格加 `grid-cols-1` + 子项 `min-w-0`，窄视口不再有页面级横向滚动。目录「全部」页的预览 `<ul>` 移出 `<button>`（现状 5 处嵌套、按钮可访问名 272 字符）。
- **市场补完整性**：写出总数、提供「继续加载」（服务端已有 page 参数与 `total`），新增「未归类」chip 让不属于任何线的 22 个包可达；线级 chip 的计数与它列出的条数一致。
- **卡片身份行**：徽章从标题行移到独立一行，名称保住完整宽度；v2 的 `identity.mark` 字块与 market 卡一致地渲染。
- **详情页排印**：正文限宽到舒适行宽（≈68ch）、标题层级连续（H1 之下用 H2）、锚点栏 sticky。
- **预览文案按 locale**：`plaza-export.mjs` 的 `previewBlurb` 先取当前 locale 的 human 槽，再退回 en；同一张卡不出两种语言。

**非目标**：不动服务端 `/api/packs` 的分页上限与排序；不合并目录与市场成同一个卡片组件（两个面承载不同动作——目录是「找」，市场是「取」，合并会让其中一边的语义变模糊）；不改 manifest 校验、发布闸与显示字段的形状。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `facet-platform`: 目录物种卡片必须显示材料自己的名字与它自己的那句承诺，且必须按读者当前语言取文案；窄视口零横向滚动（既有条款已写，但实测三页全破）；详情页排印的层级连续性与可读行宽。
- `pack-marketplace`: 列表必须如实声明总数并让每一条都可到达——今天 142 条里 92 条在没有搜索词的情况下不可见，22 条在任何线级筛选下都不可达；卡片身份行（名称优先于角标）。
- `agent-materials-plaza`: 静态导出物里的预览句子必须与读者当前语言一致。

## Impact

- 前端：`facet/web/src/catalog-model.ts`、`facet/web/src/CatalogView.tsx`、`web/src/components/packs/PackMarketView.tsx`、`web/src/components/packs/PackCard.tsx`、`web/src/components/packs/PackDetailPage.tsx`
- 导出物：`scripts/plaza-export.mjs`（`buildPreview` / `previewBlurb`）
- 测试：`scripts/test-catalog-model.mjs`（真 payload 形状 × 5 locale）、`e2e/facet-shell.spec.js`（390 宽度矩阵扩到三路由）、`e2e/packs.spec.js`（标题不截断、预览不在 button 内）
- 无服务端 API 变更、无数据库变更、无依赖变更；出片走既有 image 链（GHA → hkccr → relay → ccr → 5 清单滚版）。
