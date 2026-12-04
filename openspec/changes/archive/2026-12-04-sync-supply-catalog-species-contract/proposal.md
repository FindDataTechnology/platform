# Proposal

## Why

物种枚举契约三处不一致：蓝图 F0 五物种 / spec 六物种 v2 / 线上七物种 v3（多 `bench-asset`）：

- spec `openspec/specs/supply-catalog/spec.md:22,28` 硬写「SHALL report **version 2**」「SHALL list **exactly six** species」。
- 实际 `facet/supply-catalog.js:46-47` `SUPPLY_SPECIES` 七项（含 `bench-asset`）、`SUPPLY_SPECIES_VERSION=3`；`:813` 路由直出。真机 `GET /api/supply-catalog/species` → `{species:[pack,skill,mcp,facade,data-anchor,bench-asset,plugin], version:3}`。
- 代码按「版本化枚举：新物种扩展枚举并 bump 版本」的规则正确 bump 到 v3；但 spec 的硬 requirement 未随 `bench-asset` 增种同步，现处于被违反状态；蓝图 F0 仍写五物种。

## What Changes

- 把 `supply-catalog` spec 升到 v3/七物种（MODIFIED 相应 requirement/scenario），保留「版本可分支」语义。
- 蓝图 F0 补注：物种枚举已扩到含 `bench-asset`（版本化，不再固定五/六）。
- 或（若产品不认 bench-asset 为顶层物种）撤回其从该端点暴露——需裁定。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无（本 change 为契约/文档同步；`.openspec.yaml` 设 `skip_specs: true`，由实现方直接更新 spec 文本与蓝图 F0）。

## Impact

- `openspec/specs/supply-catalog/spec.md`、`paas/docs/supply-domain-roadmap.md`（F0）。
- 影响人群：按枚举版本分支的客户端（spec 说 v2/六，实际 v3/七）。

**Non-goals**：不改枚举代码（已按版本化规则正确）；不改物种数据。
