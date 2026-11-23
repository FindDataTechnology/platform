# Proposal

## Why

市场卡片与详情的「承诺位」有降级链：`promise` → 描述首句 → 包名。实测 100 个在架包：

```
promise    0 / 100      audience   0 / 100      identity   0 / 100
outcomes   0 / 100      examples   0 / 100      domain     2 / 100
```

不是代码不支持——`pack-display-format` 的 v2 字段早已实现并有校验、有降级链。**是没人写。** 于是每张卡片都落在降级链末端：4 列布局下标题被截成 `Investm…`、`Lex · Zh…`。这正是「看不出来是做什么的」的另一半根因（前半是渲染丢数据，已由 overhaul-pack-detail-presentation 解决）。

但「没人写」这件事**当前不可见**：`coverageBoard` 只对账 en 副轨覆盖（`localeCoverage` 的分母是作者已写的中文面），一个连 `promise` 都没写的包在它眼里是 100% 覆盖的。

## What Changes

- 新增一条**显示字段缺口对账**（`displayFieldGaps`），按包统计 v2 显示字段的缺失，接在既有 curation coverage 读面旁（不改造它：那是 en 副轨的分母，两者问的不是同一个问题）。
- 运营面（`#/curate`）新增一个「显示字段缺口」视图：可按字段过滤（「哪些包没有 promise」）、按缺口数排序、每行链到该包的编辑面。
- **不批量代写**：promise 是作者对产品的承诺，代写等于编造。这条 change 只让缺口可见、可排序、可点击，不生成任何文案。
- **不降门槛**：不改 `pack-display-format` 的字段上限与形状。已发布的 0 采纳是内容问题，不是规格问题。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `pack-display-format` — 新增一条：显示字段的**缺口必须可对账**。分发这些字段的读面必须能回答「哪些包缺哪个字段」，且该对账不得与 en 副轨覆盖混为一份分母。

## Impact

- **服务端**：`gateway/packs.js` 新增 `displayFieldGaps()`（与 `coverageBoard` 并列，同一条 SELECT 取 latest manifest）；`GET /api/packs/curation/display-gaps`。
- **前端**：`facet/web/src/CurateView.tsx` 新增一块（复用既有表格与 filter 形态）。
- **测试**：`scripts/test-display-field-gaps.mjs`（新增）；curation e2e 一条。
- **不改**：`lib/pack-locale-coverage.js`（en 分母）、发布门校验、任何已有的降级链。
