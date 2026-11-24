# Proposal

## Why

2026-11-24 把 142 个在架包的六项显示字段补齐（identity / promise / audience / outcomes / examples / domain，全部 0 缺失）。数据面已经扎实，但**这些数据没有回流到发现路径上**：

- **市场卡片**：`display.outcomes`（每包 2–5 条「你会得到什么」）在响应里，卡片一条不渲染。读者要知道这包给什么，必须点进详情。
- **目录「全部」页签**：只有 5 张物种卡（名字 + 数字 + 一句描述），下面 900px 空白。`facet-platform` spec 写着「present each species' count **and a short preview**」，实现从来没做过——这条要求是本次补的字段补齐之后才有意义的。
- **落地页**：叙事完整（讲清五物种、机制链、给谁用），但 142 个包一个实例都不露。访客读完知道「这里有什么类别」，不知道「这里有什么东西」。

三处指向同一个症状：**有货，但看不见。**

## What Changes

- **市场卡片在承诺位之下加「你会得到什么」**：取 `display.outcomes` 前 2 条，`·` 分隔，单行 clamp。banner 位保持五槽位不变（这是槽位内增补，不是新增槽位）。
- **目录「全部」页签的每张物种卡内嵌该物种的实例预览**：每物种 3 条 `{name, blurb}`，其中 pack 用 `display.promise`、其余四物种用 `annotation.summary`（回落到 `description`）。无预览数据的物种只显示名字（不编造）。
- **落地页的「素材目录入口」段从灰底物种名换成 3 张真实缩略卡**（跨物种混编，带各自的物种标签）。这**破了一处既有契约**：`IntroView` 的「恒静态、无 live 数据」。取数失败时退回现在的灰底 chip（不静默消失）。
- **导出器 `counts.json` 增加 `preview` 段**：每物种 ≤3 条 `{name, blurb, badge}`，从已在内存里的 `materials` 取，不新增抓取。目录页与落地页共读这一个静态产物。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `facet-platform` — 「The material catalog is one page, loaded one species at a time」：把已写但未实现的「short preview」落成可检验的要求（每个物种 ≤3 条、无数据时只显示名字）；同时明确 preview 必须来自导出产物而非运行时全量抓取。
- `facet-platform` — 「The entry page's height is bounded」：入口页允许**一处**有界的 live 预览（≤3 条），并规定失败时的降级形态；仍然禁止把库存搬进入口页。
- `pack-marketplace` — 「市场卡片按五槽位呈现」：承诺位之下允许「你会得到什么」的一行摘要（≤2 条），并规定缺 `outcomes` 时整行不渲染（不占位、不补默认）。

## Impact

- **导出器**：`scripts/plaza-export.mjs`（`counts.json` 加 `preview` 段）。纯加法，不动 `catalog.json` / `snapshot.json` 的形状。
- **前端**：`web/src/components/packs/PackCard.tsx`（outcomes 行）、`facet/web/src/CatalogView.tsx`（物种卡内嵌预览）、`facet/web/src/EntryView.tsx`（入口段缩略卡）。
- **文案**：五语补 `catalog.preview.more`（「还有 N 条」类）与入口段缩略卡的物种标签；复用既有 `catalog.species.*`。
- **测试**：`scripts/test-material-previews.mjs`（新增，校验导出产物的 preview 形状与「无数据不编造」）、`e2e/facet-shell.spec.js`（目录预览可见、入口段缩略可见、卡片 outcomes 行）。
- **spec**：`facet-platform` 两处 MODIFIED + `pack-marketplace` 一处 MODIFIED。
- **不改**：任何服务端路由、`display` 投影、`DISPLAY_KEYS`、六项字段的校验规则。
