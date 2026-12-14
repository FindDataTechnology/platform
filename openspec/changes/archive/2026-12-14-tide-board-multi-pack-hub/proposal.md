---
stories: [us-many-pack-dashboards]
---

## Stories

- us-many-pack-dashboards
# Proposal: tide-board-multi-pack-hub

## Why（用户 2026-12-13）

「如果有多个 pack 的多个 dashboard 也完全展示不出来」。现状：
- pack 自带看板的**托管面已存在**（`facet/pack-dashboard-routes.js`，`/api/pack-dashboard/<packId>/`），
  壹座侧入口也有（`web/src/components/packs/MyPacksView.tsx`）。
- **谦面壳没有聚合面**：`add-facet-pack-dashboard-ia` 只做了「我的功能集」里的单行入口，
  没有「一眼看到我装的 N 个 pack 的 N 块看板」的总览；tide 自身的人工看板（三面）与
  pack 来源的看板在界面上也没有边界。

## What Changes

1. **看板总览**（`#/fleets?view=boards` 深链，沿用既有 hash 内子视图纪律）：列出本机
   已装且 `manifest.dashboard` 存在的 pack，每组显示 packId/版本/名称 + 「打开看板」。
2. **来源边界**：总览把「tide 人工看板」（attention/stories/activity，非 pack 来源）与
   「pack 看板」（packId 来源）分成两块，各自标来源；不混列。
3. **生命周期跟随**：装即出现、卸即消失（读 `db.listInstalledPacks()`，与
   `add-facet-pack-dashboard-ia` 的 `GET /api/mypacks` 同源），宿主零发版。
4. **不做**：不做看板内嵌 iframe 聚合成一页（首版是「总览 + 逐个打开」，不是拼图）；
   不改 pack-dashboard 托管语义。

## 判据（对应蓝图 ac-mpd-1..3）

- 装 3 个带看板 pack → 总览出现 3 组，按 pack 分组，总数精确等于「装了且声明了」的数量。
- tide 人工看板与 pack 看板分块且各自标来源。
- 装卸一个带看板 pack → 刷新即增减，无需宿主改动。
