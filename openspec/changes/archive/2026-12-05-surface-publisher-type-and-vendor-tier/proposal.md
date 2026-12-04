# Proposal

## Why

要「做市场」（对外、有外部创作者），用户必须一眼看出**这个包是谁出的**。现状是三层信号各在一处、且最关键的对外市场面完全没有：

| 信号 | 数据源 | 对外可见性（真机核实） |
|---|---|---|
| 官方作者 | `OFFICIAL_AUTHOR_EMAILS` → `isOfficial()`（`gateway/packs.js:1730-1736`） | `/api/packs` 带 `official:true/false` ✓；`catalog.json` 144/155 带 `badges.official` ✓；`/api/packs/official` 聚合 ✓ |
| 认证供应商 | `vendor_profiles` 表（slug/display_name/`vendor_members` 角色/`vendor_audit`）（`gateway/vendors.js:34-49`）；`pack_versions.vendor` 署名 | **任何对外面都没有** ✗ |
| 社区 | 默认（非以上两者） | 无标注 |

**关键缺口**：`marketplace.json`（Claude Code 插件市场实际消费的机器面）的条目只有 `['name','source','description','version','author','category','featured']`——**既无 `official` 也无 `vendor`**（真机 155 条统计均为 0）。外部 AI/客户端从这张面完全看不出包的来源性质；而 vendor 体系建了表、做了 onboarding 与审计，却没有消费面。

另外 `catalog.json` 的 `badges.official` 只能表达二元（官方/非官方），**无法表达「认证供应商」这一档**，与「做市场」需要的三档（官方/认证供应商/社区）不符。

## What Changes

- **定义统一的发布方类型（派生，不新增手填字段）**：
  - `official` = 作者在 `OFFICIAL_AUTHOR_EMAILS` 名单（既有唯一来源，不得由作者自声明）；
  - `vendor` = 该版本 `vendor` 署名匹配到存在的 `vendor_profiles.slug`（附 `vendorName`/`vendorSlug`）；
  - `community` = 其余。
- **铺到所有对外读面**：`/api/packs`（已有 official，补 vendor/tier）、`marketplace.json`（补 `publisher:{type,vendorSlug?,vendorName?}`）、`catalog.json` 的 `badges`（补 `publisherType` 或与 official 并存的 tier 字段）、市场卡片 UI 如实渲染三档徽标。
- **保持兼容**：`official` 布尔保留（既有消费方零变化），新增字段是 additive。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。把既有 vendor/official 信号铺到对外面，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `gateway/packs.js`（读面字段派生）、`facet/marketplace-json.js`（条目补 publisher）、`scripts/plaza-export.mjs`（badges/tier）、`facet/web` + `web` 卡片徽标。
- 影响人群：外部 AI/客户端与人类买家（判断来源可信度）。

**Non-goals**：不做审核流程/五态机（外部创作者开放时另立，见「生命周期」讨论）；不改 vendor 表结构与 onboarding；不做「官方」自我声明。