# Change: facet-collab-metrics-regression

## Why
O10 收口后看板真实运行暴露两个可用性问题：指标对比区自动配对只按 generation 选择最新两个 cohort，会在窗口大小不同时直接报 `对比双方窗口大小必须一致` 红错；`listCohorts` 的 SQL 先按 cohort_key 执行 `LIMIT` 再在 JS 排序，可能漏掉最新计算的 cohort。同时 O7/O8 文档约定的“北极星下降需连续 2 个窗口成立才判回退”尚未由跨窗口趋势入口实现，单次 compare 会过早标记回退。

## What Changes
- 新增连续窗口趋势核心：`buildTrendWindowSpecs`（epoch 对齐、连续不重叠窗口、buckets 2..12）与 `evaluateMetricTrend`（`collab-metric-trend/1`）；北极星单窗下降返回 `needs_confirmation`，连续 2 个相邻窗口下降才返回 `consecutive_north_star_drop`/`regression`；护栏、新鲜度/决策回退立即生效；小样本不判回退。
- 新增共享运行器 `lib/collab-metrics-trend.js`、HTTP `GET /api/collab-metrics/trend` 与 CLI `facet collab-metrics trend`。
- 修复 `listCohorts` 排序（外层按 computed_at DESC/window_end DESC 后再 LIMIT）并新增 `windowSizeMs` 过滤与 `window.sizeMs` 返回。
- 修复 observability 指标对比自动配对：只配对同租户、同 metricSchemaVersion、同窗口大小的两代或两 profile；可读标签含窗口时间；无兼容组合时显示明确提示；手动选择不兼容组合前端校验提示；新增“连续窗口回归检查”按钮并展示趋势判定。
- 文档 §3 指标状态表与 YAML v7 对齐并追加 §15；蓝图 version 11 新增故事 `us-collab-metrics-regression`。

## Impact
- 代码：`lib/collab-metrics.js`、`lib/collab-metrics-trend.js`（新）、`lib/collab-metrics-store.js`、`facet/collab-metrics-routes.js`、`facet/cli/collab-metrics-commands.mjs`、`facet/web/public/observability.html`。
- 测试：`test/collab-metrics-core.test.mjs`、`test/collab-metrics-regression-pg.test.mjs`（新）、`facet/collab-metrics-routes.test.mjs`、`facet/observability-html.test.mjs`。
- 文档：`docs/long-term-collaboration-metrics.md`、`product-blueprints/long-term-collaboration.yaml`、`openspec/specs/collab-metrics/spec.md`。
- 指标目录 version 与 metric_schema_version 保持 7/1；不修改既有 35 项指标公式与分母口径；不引入 SQLite。
