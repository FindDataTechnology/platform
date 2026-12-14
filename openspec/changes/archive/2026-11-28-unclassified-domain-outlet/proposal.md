# Proposal

## Why

`pack-domain-taxonomy` 第 3 条要求：无法归入任何领域的条目 SHALL 落入一个显式的「未归类」档，策展面 SHALL 把它作为待办高亮。**这一条从未实现。**

生产实测（2026-11-28，facet `packs.db`）：164 个在架 pack 里 **21 个（13%）`domains` 为空**。分面只呈现 `count > 0` 的词表项，所以这 21 个包在任何领域 chip 下都不出现——它们只活在「全部」列表里，运营看不见该补哪些。

`?domain=` 的筛选走 `json_each(p.domains)`，空数组匹配不上，所以也无法专门筛出它们。

## What Changes

- 分面新增一个**保留 slug** 的「未归类」出口，计数等于 `domains` 为空的在架条目数；计数为 0 时不呈现（与既有词表项同律）。
- `?domain=<保留 slug>` 可筛出这批条目；与正向领域筛选互斥。
- 保留 slug **不在词表里**：词表是「可声明的领域」，而这一档表示「没有声明」。混进去会让作者能声明它，把一个状态降格成可选值。

## Capabilities

### New Capabilities

（无——这是对既有能力的补齐）

### Modified Capabilities
- `pack-domain-taxonomy`: 第 3 条「未归类条目有显式出口」从规格变成有实现的读面（分面计数 + 筛选分支）。

## Impact

- `lib/pack-taxonomy.js`：新增 `UNCLASSIFIED_SLUG` 与 `unclassifiedFacet()`。
- `gateway/packs.js`：分面计数追加该档；`list()` 的 `domain` 筛选新增互斥分支。
- 不改任何存储、不改发布校验、不改可见性。零迁移。
