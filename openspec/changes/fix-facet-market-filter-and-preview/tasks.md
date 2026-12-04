# Tasks

## 1. 清除筛选完整复位

- [ ] 1.1 `web/src/components/packs/PackMarketView.tsx:681`：空态「清除筛选」同时 `setSearch("")` 与 `writeFilters({search:"",category:"",domain:"",unlined:false,official:false})`，再 `refresh` 全量。验证：搜 `zzzz`→空态→点清除，输入框清空、URL 无 `q=`、列表全量，刷新仍全量。
- [ ] 1.2 计数口径：`:695` `shown` 改用 `visiblePacks.length`，或把 official/规模过滤下推服务端。验证：开「官方」后 `showing N of M` 的 N 等于可见卡数。

## 2. 门厅预览键映射 + 覆盖

- [ ] 2.1 `facet/web/src/EntryView.tsx`：`preview` 取数用与 `CatalogView` 同一套 `official-data→data-anchor` 映射（或统一 `buildPreview` 键名），使 `data-anchor` 预览不再恒空。验证：counts.json 有 `official-data` 预览时门厅能显示 data-anchor 缩略。
- [ ] 2.2 `mixPreview`：轮转起点/条数保证 `facade`/`data-anchor` 有机会出现（提高 `ENTRY_PREVIEW_COUNT` 或按物种偏移起点），某物种空才跳过。验证：健康数据下门厅 3 条缩略不固定只来自 pack/skill/mcp。
- [ ] 2.3 门厅与橱窗对同一素材的呈现一致（名字/计数/出处）。验证：抽查同一条 material 在 `#/`（门厅）与 `#/catalog`（橱窗）一致。

## 3. 验收

- [ ] 3.1 单测/组件测：清除筛选复位状态；`mixPreview` 在 5 物种都有数据时能覆盖非前三种；`visiblePacks` 计数一致。
- [ ] 3.2 真机：市场筛选→清除后输入/URL/列表一致；门厅缩略覆盖 facade/data-anchor；附证据。
