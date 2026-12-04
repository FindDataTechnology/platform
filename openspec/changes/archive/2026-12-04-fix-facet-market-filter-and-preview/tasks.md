# Tasks

> 实现提交 `1eacacce7`（gitee/main）。`skip_specs: true`。

## 1. 清除筛选完整复位

- [x] 1.1 `PackMarketView.tsx` 空态「清除筛选」同时清 search/category/domain/unlined/official/size 状态与 URL，再全量 `refresh`。（`1eacacce7`）
- [x] 1.2 `showingOf` 计数改用 `visiblePacks.length`（含客户端过滤）。（`1eacacce7`）

## 2. 门厅预览键映射 + 覆盖

- [x] 2.1 `facet/web/src/EntryView.tsx`：`preview` 取数把 `official-data` 映射为 `data-anchor`（与 `CatalogView` 同名）。（`1eacacce7`）
- [x] 2.2 `mixPreview` 起点按 sessionStorage 偏移轮转，使固定 3 条也能覆盖 facade / data-anchor；某物种空才跳过。（`1eacacce7`）
- [x] 2.3 门厅与橱窗对同一素材用同一套 `resolvePreviewRow` / 物种命名，呈现一致。（`1eacacce7`）

## 3. 验收

- [x] 3.1 单测/组件测（清除筛选复位、`mixPreview` 覆盖非前三物种、`visiblePacks` 计数）：本仓无 React 组件测试运行器，改为把三处判定抽成纯函数（`facet/web/src/catalog-preview.ts`、`web/src/components/packs/market-filter.ts`）后用 node 内置测试器覆盖——`scripts/test-facet-market-filter-and-preview.mjs`（6 例，`node --test` 全绿，随 `scripts/test-*.mjs` 自动进 CI 单测车道）。
- [~] 3.2 真机：市场筛选→清除、门厅缩略覆盖 facade/data-anchor 未执行（live 验证，待部署后补）。
