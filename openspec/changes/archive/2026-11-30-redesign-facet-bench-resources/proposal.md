# Proposal

## Why

知验台（law-bench bench）产出的本体/标准/对齐等，是客户主要通过**谦面（facet）**查看与使用的成果。但今天谦面看不到：

1. 我们新建的 `standards` 域（4057 概念/1699 行业/对齐 6035）**从未 publish**，而谦面只读 `/api/public/overview`（仅列已发布快照）→ 域不在目录里（"没同步"= 没发布，不是没建）。
2. 即便发布，机器面 `/api/v1/distribution/{domain}/ontology` **只含 entities+relationships**，把「对齐到哪些公开标准 + 覆盖率」这层最值钱的信息丢掉 → 客户在谦面看不到。
3. 谦面的 `CatalogView / BenchAssetDetail / OntologyGraph` 很薄、不好看。

内部成果默认都是公开的，但要能按域配置「公开/需登录/私有」。本变更把谦面做成知验台数据的**客户主视图**：发布到位、主信息（实体 + 标准对齐 + 覆盖率）看得清、页面好看、且可见性可配。

## What Changes

- **上游（law-bench，跨仓前置）**：`publish_domain(standards)` 并重发 `erp/gov/finance`；机器面 ontology 投影**新增 `standards[]` 与 `coverage` 摘要**（公开标准清单、每类对齐数、覆盖率、as_of/version/digest，含真实术语 IRI）；新增**每域可见性配置 `public|login|private`（默认 public）**，并在 `/api/public/overview` 与机器面按可见性裁剪。
- **谦面（本仓）**：扩展 `supply-catalog` 消费新投影；用 **impeccable** 重设计 `CatalogView`（目录卡片：域 + 实体数 + 标准徽章 + 覆盖率 + 新鲜度）、`BenchAssetDetail`（覆盖率台账、按标准分组的对齐表、实体类型分布、图谱、实例分页/搜索、导出）、`OntologyGraph`；匿名/登录按可见性呈现（默认公开）。
- 守 `facet/DESIGN.md` token（字号/间距/微标白名单/每页一个 h1），不另起视觉体系。

## Capabilities

### New Capabilities
- `facet-bench-resources`: 谦面作为知验台数据主视图——目录/详情/图谱呈现「已发布本体 + 公开标准对齐 + 覆盖率」，按每域可见性（public/login/private，默认 public）裁剪，impeccable 重设计且守设计契约。

### Modified Capabilities
<!-- 无：上游投影/可见性属 law-bench 仓（跨仓前置，见 Impact）；本仓新增 facet 视图能力 -->

## Impact

- **paas/facet**：`facet/web/src/{CatalogView,BenchAssetDetail,OntologyGraph,DomainsView}.tsx`、`facet/supply-catalog.js`（消费新投影）、i18n 五语、`facet/web/DESIGN.md` 纪律。
- **跨仓前置（law-bench-internal）**：`scripts/publish_domain`（发布 standards 等）、`distribution.build_manifest` / `/api/v1/distribution/{domain}/ontology` 扩展 standards+coverage、`public_overview` 可见性裁剪、域配置表加 `visibility`。
- **数据**：生产 standards 域已建（无需再灌）；本变更只发布与投影，不改数据内容。
- **风险**：可见性默认 public，需确认无敏感域被误公开；投影新增字段需向后兼容旧读者；缓存 TTL（facet 300s）导致最多 5 分钟延迟，需在 UI 标注新鲜度。
