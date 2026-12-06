# Tasks

> 归档时清单未勾（stale），代码与单测已在 main：`722135934`（buildGraph external/scope + 渲染）、`f39f29ab3`（外域边不被 cap 截掉）；已出片上产。

- [x] 1 buildGraph 标记 external/scope（含单测：合格引用 → external，本地键 → 普通）。
  - 证据：`facet/supply-catalog.js:449-488`；`scripts/test-supply-catalog.mjs:755` 与 `:770` 两条单测。
- [x] 2 OntologyGraph 渲染外部节点（虚线 + scope 标签 + tooltip），i18n 5 locale。
  - 证据：`facet/web/src/OntologyGraph.tsx:343-368`（`strokeDasharray={n.external ? "3 3" : undefined}`、scope 前缀、tooltip）。无新增 UI 文案：tooltip 用 key/scope 原值，故无 5-locale 词条。
- [~] 3 出片滚 facet；ego 登录复核 finance 图出现外部节点，无跨域拉取。
  - 出片已做：`all-services/prod/facet.yaml` platform `sha-9b989b5`（2026-12-01 滚动，源 `c725aae` 含上述两提交）；线上 bundle 实测含 `strokeDasharray:F.external?"3 3":void 0`。未记录 ego 登录后 finance 图的数据面复核。
