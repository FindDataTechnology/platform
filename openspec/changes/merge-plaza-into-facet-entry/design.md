# Design

## Context

动机见 proposal.md「Why」。这里只记约束（2026-11-21 实测）：

- `facet/index.js` 的静态挂载顺序：`express.static(SITE_ROOT, {index:"index.html"})` 在
  `express.static(WEB_DIST)` 之前。`SITE_ROOT` 里有一个 `index.html`（门厅页）时，`GET /`
  被它吃掉，SPA 的 hash 路由全部失效。
- `seedFrontHall` 会把 `site-plaza/index.html` 等页面资产铺进 `SITE_ROOT`——这是回归的直接来源。
- SPA 现有视图：`#/`(IntroView) `#/packs` `#/mcp` `#/docs` `#/mine` `#/curate` `#/studio` `#/fleets`。
- 广场静态页：`site-plaza/{index.html(160 行), script.js(271 行), style.css(143 行)}` +
  `locales/{5 份, 每份约 120 键}`。画廊取数用 `generated/catalog.json` 与 `generated/counts.json`。
- SPA i18n：`web/src/locales/{5 目录}`，`scripts/check-locales.js` 强制 key-set parity。
- 机器面（`/llms.txt` 等）与素材页（`/generated/materials/*`）由导出器产出，路径与本次无关。

## Goals / Non-Goals

**Goals:**

- `GET /` 回到 SPA；八个 hash 视图全部可达——这是本次最重要的验收。
- 广场的四段叙事与 IntroView 的两段合成一个入口页，素材为主。
- 画廊在 React 里保持原有降级语义（live → 快照 → as-of 日期，永不空）。
- 机器面、素材页、导出链零改动。

**Non-Goals:**

- 不重做广场文案（迁移，不重写）。
- 不改 `agent.`/`skills.`/`mcp.` 三个兼容门（它们刚验过）。
- 不动导出器与 `plaza-export-schedule.js` 的导出/换目录逻辑——只改它铺不铺 `index.html`。
- 不引入前端路由库（继续用现有 hash 方案）。

## Decisions

### D1 根路径归 SPA，门厅不再铺 `index.html`

**决定**：`seedFrontHall` 的资产清单里去掉 `index.html`；`SITE_ROOT` 的静态挂载保留
（它还要服务 `style.css`/`locales` 等，供兼容门与素材页辅助），但**入口页由 SPA 渲染**。

**为什么不直接删掉 SITE_ROOT 挂载**：`/generated/*` 与素材页就在它下面，删了机器面就断。
真正的判据是「`GET /` 必须落到 WEB_DIST 的 index.html」，所以最小改动是让那个位置的
`index.html` 不存在。

**被否**：把 SITE_ROOT 挂载移到 WEB_DIST 之后。顺序换了能修好 `/`，但 `SITE_ROOT` 里若
残留别的 `index.html` 会再次悄悄接管——**用文件存在性做路由是隐式的**，不如让那个文件
根本不出现。

### D2 入口页 = 一个新视图组件，不改 IntroView 的对外语义

**决定**：新建 `EntryView.tsx`，按「素材有什么 → 素材目录 → 怎么供给 → 团队模板 →
创作路径 → 给谁用」排版；`#/` 指向它。`IntroView.tsx` 的两个叙事段**作为组件被 EntryView 复用**
（拆出其 section 子组件），而不是把 IntroView 整个塞进去再改。

**被否**：直接改 `IntroView.tsx` 加上四段。它现在的 205 行是一个完整的产品介绍视图，
混进素材叙事会让它变成两件事的杂糅，且既有 16 个键的语义会被稀释。

### D3 画廊重写成受控组件，状态机原样搬运

**决定**：新建 `MaterialGallery.tsx`。状态机与现有 `script.js` 一一对应：

```
  locale 由 shell 的 i18n 提供（不再自己读 localStorage）
  catalog: 先 fetch generated/catalog.json（快照）
  live:    再 fetch /api/marketplace/marketplace.json（实时）
  显示态:  live 成功 → 实时列表     live 失败 → 快照 + as-of 日期
  永不空:  只要快照能读出来，就不渲染空列表
```

**判据**：把 `/api/marketplace/marketplace.json` 指向一个不存在的端口，画廊必须仍显示
快照与 as-of 日期（这条在现有静态页上成立，重写后必须仍然成立）。

**被否**：iframe 嵌现有静态页。会引入第二套 i18n 与第二套样式，且 hash 路由无法驱动它。

### D4 i18n 键迁入 facet 命名空间，不另立第二套

**决定**：广场 locales 的键按语义分到 `entryPlaza.*`（叙事）与 `entryGallery.*`（画廊 UI），
并入 `web/src/locales/*`。**不保留 `site-plaza/locales/` 作为运行时依赖**。

**为什么必须迁**：SPA 的语言切换器只认自己的 i18n 上下文；两套字典并存会让「切了语言但画廊没变」
成为常态。`check-locales.js` 还会当场判红缺译——这是我们要的。

**被否**：让画廊继续 fetch `site-plaza/locales/*.json`。那就是两套字典，且五语齐不齐
没有任何闸看着。

### D5 校验器的一条硬约束：MODIFIED 保留原场景名

**决定**：delta 里改内容不改场景名。上一轮归档时踩过一次（`registry-product-home` 的
RENAMED 找不到源 header），这次 `openspec validate` 连报四次「omits scenario」。

**代价**：有些场景名会与正文语义不完全贴合（如「intro stays static」现在只覆盖叙事段）。
接受——名字是归档的锚点，正文是事实。名字与正文的张力，比丢一个场景好。

## Risks / Trade-offs

- **五语翻译量**：约 120 键 × 5 语。parity 闸会红，意味着不能只改中文先上。——
  缓解：迁移时先跑一次键集合并脚本，缺译逐条补齐再提交。
- **画廊重写是最有状态的部分**：三条语义（live / 快照 / 永不空）必须逐条对齐。——
  缓解：先写一个离线夹具（快照 + 一个不可达的 live 端口），三条各一条测试。
- **`SITE_ROOT` 里可能已存在旧 `index.html`**（上一版铺进去的，hostPath 上还在）。——
  缓解：`seedFrontHall` 不只不写，还要**主动删掉**残留的 `index.html`；否则改了代码
  线上照旧被旧文件接管——这正是本次回归的形状。
- **入口页变长**：八个视图的导航必须仍然一眼可见。——
  缓解：入口页顶部保留主导航，叙事在折叠之下。
- **`#/` 语义变化**：老用户书签 `/` 现在看到的是入口页而不是纯 intro。——
  缓解：入口页包含 intro 的全部两段，不丢内容。

## Migration Plan

1. 后端：`seedFrontHall` 去掉 `index.html` 并在铺之前删残留；`index.js` 挂载顺序复核。
2. 前端：先加 `MaterialGallery` + 测试（离线夹具三条语义），再加 `EntryView` 拼装。
3. i18n：键迁入 + 五语补齐 + parity 闸绿。
4. 出片 → preflight（`GET /` 是 SPA、八视图可达）→ 滚 tag → 真机验。

**回滚**：镜像回到上一 tag。注意 hostPath 上的 `index.html` 会被新代码删掉，
回滚后老镜像的 `seedFrontHall` 会重新铺——两版行为可共存。

## Open Questions

（无）

## 实施中发现的偏差（2026-11-21，实施时补记）

**D6 纯函数拆到 `.ts`，不在 `.tsx` 里。** 组件直接把 `mergeMaterials` / `filterMaterials`
写在 `.tsx` 里时，`node --test` 无法 import（`ERR_UNKNOWN_FILE_EXTENSION`）。而这三条语义
恰恰最该被钉住，且渲染测试对语义错误常常仍能通过（假绿）。拆成 `gallery-model.ts` 后
用 `node:test` 直接断言，不需要引入任何测试框架。

**D7 产品介绍块不能随 `IntroView.tsx` 一起消失。** 第一版入口页只搬了团队模板与创作路径
两段，漏掉 hero / 快速开始 / 路径图 / 三卡片 / line 回链——这些都在 `facet-platform`
spec 里点名要求。修法不是删掉旧文件，而是把它降为 `ProductIntroSection` 由入口页复用，
内容一字未改。「文件没人引用了」不等于「内容可以不要」。
