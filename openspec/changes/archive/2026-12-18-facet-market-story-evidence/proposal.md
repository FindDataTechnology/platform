---
stories: [us-fm-filter-two-axes, us-fm-one-listing-rule]
---

# Proposal: facet-market-story-evidence — 谦面市场 2 条 ready 故事证据闭环

## Why

facet-market 蓝图 4 条 ready 故事零挂接。其中 2 条的验收对象**真实可断言**（本仓）：
- us-fm-filter-two-axes：物种集合必须与 `facet/supply-catalog.js SUPPLY_SPECIES`
  一致（纯常量，可机器比对）。
- us-fm-one-listing-rule：「准入判定都走 loadListedPacks 同一函数（禁止第二份拷贝）」
  ——实测全库只有 1 处定义，且 `scripts/test-facet-marketplace-repo.mjs` 真调它做
  direct vs 浏览面的同一性比对。

另 2 条（匿名浏览 / 订阅安装）的验收锚在 facet.js:1693 与 domains.json facet 条目，
也可断言（access=public、entry=web），随后续批次挂接。

## What Changes

- links.changes: 2 条 → 本 change；
- acceptance.yaml 4 场景对 supply-catalog 常量与 marketplace-json 单一实现断言；
- 脚本 scripts/test-facet-market-stories.mjs。
