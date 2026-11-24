# Design

## Context

见 proposal.md「Why」。既有约束（都在 spec 里，本设计不重开）：

- **目录「全部」页签不拉全量**（facet-platform R29）—— 预览只能来自静态导出物；本设计与它兼容：改的是物种页签的卡，不是「全部」页的取数方式。
- **入口页高度不随库存增长**（facet-platform R30）—— 本设计不动入口页的条目上限。
- **市场投影原样携带 v2 显示字段**（pack-display-format）—— 目录读 `/api/packs` 时同样原样使用，不做二次改写。
- 服务端 `/api/packs` 已有 `locale`、`category`、`domain`、`search`、`page`、`pageSize`（上限 100，`gateway/packs.js:823`）。本设计**不新增服务端接口**。

实测基线（2026-11-24，线上 `facet.finddatatech.cloud`）：

| 项 | 值 |
|---|---|
| 目录 pack 卡标题 = 包 id | 142 / 142 |
| 390px `main.scrollWidth` | `#/packs` 529、`#/catalog` 1196、`#/` 600 |
| 市场渲染条数 / 服务端 total | 50 / 142 |
| 不属于任何线、任何 chip 都筛不到的包 | 22 |
| 1440 首屏标题被截 | 49 / 50 |
| 详情页高度 / 行宽 | 6324px / ≈110ch |

## Goals / Non-Goals

**Goals**：目录与市场对同一个包说同样的话、用同一种语言；窄视口零横向滚动；列表的每一条都可达且总数可见。

**Non-Goals**：不合併目录与市场为同一卡片组件。两个面承载不同动作（目录 = 找，市场 = 取），合并会把「订阅/安装」混进一个纯浏览面，或把 `href` 语义压平。共享的只有**取数口径**与**文案字段**，不是组件。也不动服务端分页上限与排序。

## Decisions

### D1 · 目录 pack 物种读 `/api/packs`，不读 marketplace.json

`marketplace.json` 是给 Claude/Codex 客户端加载器用的外部契约（`manifest` 字段集被客户端钉死），它的 `name` 是包 id。目录要的是「给读者看的卡」，与市场同一份投影。改 `SPECIES_SPECS` 的 pack 端点为 `/api/packs`，`listKey` 为 `packs`。

**替代方案**：给 `marketplace.json` 增加 `displayName` 字段 —— 被否，那会把展示关注点塞进一个对外契约，且 `plugin.json` 结构有「保持不变」的 spec 约束。

**分页**：服务端上限 100，pack 共 142 ⇒ pack 物种取两页合并（`page=1&pageSize=100` 再 `page=2`）。目录的其他物种是单请求，故取数函数按 species 返回「一次或多次请求」的数组；请求数由响应里的 `total`/`pageSize` 决定，不硬编码 2。

### D2 · 文案按 locale 取，规则统一为一句话

每个物种的「显示名 / 摘要」按同一优先级取：

```
display（pack）→ annotation.human[locale] → annotation.human.zh → 顶层 name/summary/description
```

- pack：`name`、`display.promise`（缺则 `description` 首句）。
- facade / data-anchor：`annotation.human[locale]`（实测 56/56 与 483/483 都带五语）。
- mcp / skill：既有 `annotation.name` 优先的规则保留，其后接 `annotation.human[locale]`。

`toCatalogItem(species, raw, locale)` 增加第三参；locale 缺省 `"zh-CN"` 时行为与今天逐字节一致（兼容不变量）。归一化复用服务端同一个策略：`zh*` 落 `zh`，`en-US` 找 `en`。

### D3 · 窄视口：网格补基础列，子项 `min-w-0`

根因是 `grid gap-3 sm:grid-cols-2`——`sm` 之前没有显式列，隐式单列宽度取 max(min-content)，而卡片 min-content 到 505px。**修法不是给少数元素打补丁，而是把「基础单列」写进类名**：`grid grid-cols-1 gap-3 sm:grid-cols-2 …`，且列表子项带 `min-w-0`。验收用 `main.scrollWidth === clientWidth`，不靠肉眼。

**替代方案**：全局 CSS `main .grid{grid-template-columns:minmax(0,1fr)!important}` —— 已在浏览器里验证能修三页，但它是 `!important` 覆盖，会和每个网格自己的响应式列打架。只作为「归因实验」，不入代码。

### D4 · 市场补完整性：总数 + 继续加载 + 未归类 chip

- 服务端已返回 `total`，客户端目前丢掉。保留它并渲染「已显示 N / 共 M」。
- 「继续加载」按钮追加下一页（`page` 递增，保留 search/category/domain）。与目录的 `catalog.loadMore` 同一种交互与文案。
- **未归类 chip**：线级 chip 的集合来自 `facets.lines`（已声明的线）。不属于任何线的包需要一个入口 → 新增一个 chip，取 `total - Σ(line.count)`；服务端用「不属于任何线 slugs」表达（`category` 既不属任何线词也不为空）。这需要一个新的筛选参数 —— 选 `category=__unlined__`（哨兵值）还是 `unlined=1`？

**决定**：`unlined=1`。理由：`category` 的语义是「选一个类目」，哨兵值会让「未知 slug 精确匹配」的既有分支产生歧义；一个独立布尔参数含义明确，且在服务端是**一行 where**（`p.category IS NULL OR p.category = '' OR p.category NOT IN (所有线 slugs)`）。

### D5 · 卡片身份行：徽章让位给名称

名称在 flex 行里是唯一可压缩项，徽章 `shrink-0` ⇒ 名称先死。改：身份行只放「名称 + 版本」，徽章与状态标签落到紧随其后的一行（`flex flex-wrap`）。实测隐藏徽章后 1440 上名称宽 142px = 完整；移行后省下的就是这部分。

同时渲染 `display.identity.mark`：市场卡已经有线封（`SiteMark`），而 v2 的 `identity.mark` 是作者声明的字块——两者同一位置只渲一个，优先 `identity.mark`（它是这份材料的作者声明，线封是退路）。

### D6 · 详情页排印与锚点

- 正文容器 `max-width: 68ch`（≈ 现在 110ch 的 0.62 倍），代码块仍可横向滚动。
- 标题层级：`H1`（包名）之下统一 `H2`（现在 `What you get`/`Agents`/… 是 `H4`，`Version history` 是 `H2`）。
- 锚点栏 `position: sticky; top: <header height>`；390 下不渲染侧栏（现状 `railVisible: false`，保持）。

### D7 · 预览句子按 locale

`previewBlurb` 现在固定 `human.en ?? human.zh-CN`。改为按 `counts.json` 的生成 locale 取；导出物按**单一生成 locale**（`zh-CN` 主轨）产出，前端在非 zh 界面下做「翻译缺失」的显式标记？—— 不。更简单的做法：`counts.json` 的 preview **同时带五语槽**（`{ name: {zh-CN,en,…}, blurb: {…} }`），前端按当前 locale 取。代价是 counts.json 变大（5 × 15 条 × ~120 字符 ≈ 9KB，可接受），收益是「同一个卡片不出两种语言」这条对五个 locale 都成立，而不是只对 en 成立。

## Risks / Trade-offs

- **[目录 pack 卡与市场卡仍可能漂移]** → 共享的是 `CatalogItem` 的字段映射与 `display` 字段，不是组件；在 `test-catalog-model.mjs` 里钉「同一份 `/api/packs` 行同时喂给两边的映射函数，标题/摘要逐字相等」。
- **[pageSize 上限 100 让 pack 物种要两次请求]** → 目录页多一次往返；可接受（目录本来就是点了页签才取数）。若未来 pack 超过 200，循环取到 `total` 为止，不写死两页。
- **[未归类 chip 的计数会随策展变化]** → 它读 `total - Σ(lines)`，与 facet 计数同源，不会漂移。若某天所有包都归了线，chip 计数为 0 时不渲染（与线 chip 的「零计数仍显示」不同，因为「没有未归类」不是信息）。
- **[68ch 限宽让宽屏更空]** → 详情页主列旁边是锚点栏，限宽后两列关系更像文档；宽度不用来拉长行，而是留给目录树。
- **[counts.json 五语化后体积 ×5]** → 9KB，且它已经是每次发布重导的静态物；不做按语言分文件（会引入 5 个 URL 与缓存失效问题）。

## Migration Plan

1. 前端 + 导出脚本改动，随既有 image 链出片（GHA → hkccr → relay → ccr → 5 清单滚版 → ArgoCD）。
2. `counts.json` 的五语槽与前端读法必须**同批上线**：前端对旧形状（字符串）做兼容读取（`typeof v === "string" ? v : v[locale]`），所以先后顺序不致命；先发导出物或先发前端都不会白屏。
3. 回滚：滚回上一个镜像 tag 即可；数据面无变更，无迁移。

## Open Questions

- 未归类 chip 的文案键（`packs.market.unclassified`）五语翻译，随实现补；不影响结构。
