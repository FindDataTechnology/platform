# Tasks — facet-collab-metrics-regression

- [x] 1.1 核心：buildTrendWindowSpecs、evaluateMetricTrend 连续窗口判定与单窗待确认语义
- [x] 1.2 共享运行器 lib/collab-metrics-trend.js（真实 store.loadMetricData -> 逐桶快照 -> 相邻对比）
- [x] 2.1 存储修复：listCohorts 外层排序后 LIMIT、windowSizeMs 过滤、window.sizeMs
- [x] 2.2 HTTP/CLI：GET /api/collab-metrics/trend、facet collab-metrics trend、cohorts --window-size-ms
- [x] 3.1 看板：对比自动配对、兼容校验、可读标签、连续窗口回归检查入口
- [x] 4.1 测试：core / 真实 PG / routes / observability HTML
- [x] 5.1 文档：docs §3 状态对齐 + §15、蓝图 v11 故事、OpenSpec 归档与主 spec
- [x] 6.1 真实运行验证、截图、提交推送与 Tide 特殊收口
