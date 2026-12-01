# Proposal

## Why

知验台（law-bench）从 change `cross-domain-links` 起允许限定跨域引用（`<domain>/<key>`），
但谦面（facet）的本体图 `buildGraph()` 只认本域 `entities` 索引：跨域边会被渲染成
`kind=null` 的幽灵节点，看不出「这是一个外部域实体」，也无法跳转。跨域能力在 UI 上等于不可见。

## What Changes

- `facet/supply-catalog.js::buildGraph`：对含 `/` 的端点键标记 `external: true` 与 `scope`；
  非外部节点行为不变（节点上限/边上限不变）。
- `facet/web/src/OntologyGraph.tsx`：外部节点用虚线描边 + scope 前缀标签；tooltip 显示目标域；
  不跨域拉取（点击暂不跳转，目标域页路由另议——本轮先把「外部」表达出来）。
- 不修改 law-bench 契约；不合并两域的图。

## Impact

- paas：`facet/supply-catalog.js`、`facet/web/src/OntologyGraph.tsx`、i18n 文案（5 locale）。
- 需要 paas 出片与 facet.yaml hurt bump；真机用 ego 登录复核（finance 的 traded_on 边会连到外部 exchange 节点）。
