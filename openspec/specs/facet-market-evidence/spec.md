# facet-market-evidence Specification

## Purpose
TBD - created by archiving change facet-market-story-evidence. Update Purpose after archive.

## Requirements

### Requirement: 市场准入与物种集合必须单一真源

市场准入判定 SHALL 只有 loadListedPacks 一份实现（MUST NOT 出现第二份拷贝）；
两轴筛选的物种集合 MUST 与 supply-catalog 的 SUPPLY_SPECIES 逐项一致。

#### Scenario: 单一准入实现
- **WHEN** 全库搜索 loadListedPacks 的定义
- **THEN** 恰好 1 处（facet/marketplace-json.js）

#### Scenario: 物种集合一致
- **WHEN** 比对蓝图声明的物种与 SUPPLY_SPECIES
- **THEN** 逐项相同
