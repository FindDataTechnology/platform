# Proposal

## Why

谦面市场与门厅两处 UX 缺陷：

1. **「清除筛选」只清数据、不清输入/URL。** `web/src/components/packs/PackMarketView.tsx:681` 空态按钮 `onClick={() => void refresh("", "", "")}`——只重拉全量，未 `setSearch("")`、未 `writeFilters`。结果：列表恢复全量，但搜索框仍显示原查询、URL 仍带 `?q=...`；刷新页面又变回空结果。这是空态唯一给出的下一步动作，做一半让用户以为搜索没生效。
2. **计数口径错位。** `:695` `t("packs.market.showingOf", { shown: packs.length, total })` 用服务端 `packs.length`，而 `:245` `visiblePacks` 还叠加客户端 `agentCount`/`officialOnly` 过滤。开「官方」或规模筛选后，可见 8 张卡却写「showing 100 of 142」。
3. **门厅预览只取前 3 物种且键名错位。** `facet/web/src/EntryView.tsx:25` `SPECIES = ["pack","skill","mcp","facade","data-anchor"]`；`scripts/plaza-export.mjs` 的 `buildPreview` 按 `CATEGORY_ENUM`（含 `official-data`，**无 `data-anchor`**）建键。`EntryView` `mixPreview` 读 `preview["data-anchor"]` 恒空；且 3 条按固定顺序轮转，pack/skill/mcp 就凑满 → `facade`/`data-anchor` 在健康数据下**永不出现**。同一素材目录（`CatalogView` 有 `official-data→data-anchor` 映射）能看到、门厅看不到。

## What Changes

- **清除筛选完整复位**：按钮内同时 `setSearch(""); writeFilters({search:"",category:"",domain:"",unlined:false,official:false})`，让输入框、URL、列表一致。
- **计数用可见集**：`showingOf` 的 `shown` 改为 `visiblePacks.length`（或把 official/规模过滤下推服务端，使 `packs.length` 即可见数）。
- **门厅预览键映射 + 轮转**：`EntryView` 与 `CatalogView` 共用 `official-data→data-anchor` 映射；`mixPreview` 保证轮转能覆盖到 facade/`data-anchor`（提高 n 或按物种起点偏移），某物种空才跳过。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复市场/门厅的筛选复位与预览口径，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `web/src/components/packs/PackMarketView.tsx`、`facet/web/src/EntryView.tsx`（+ 共用 catalog-model 映射）。
- 影响人群：所有用市场筛选/看门厅缩略的访客。

**Non-goals**：不改服务端准入/排序；不改 counts.json 的物种定义。
