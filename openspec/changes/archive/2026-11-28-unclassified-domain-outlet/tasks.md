# Tasks

## 1. 保留 slug 与分面出口

- [x] 1.1 `lib/pack-taxonomy.js`：`UNCLASSIFIED_SLUG` + `unclassifiedFacet(count)`（计数为 0 返回 null）
- [x] 1.2 `gateway/packs.js` 分面计数：从同一条 GROUP BY 结果求未归类数，与词表项同源
- [x] 1.3 保留 slug 不在 `domainVocabulary()` 里（单测钉住）

## 2. 筛选入口

- [x] 2.1 `list()` 的 `domain` 参数新增互斥分支：`__unclassified__` ⇒ `domains IS NULL OR '' OR '[]'`
- [x] 2.2 正向领域筛选逻辑不变（未归类包仍然不会匹配任何正向 slug）

## 3. 验收

- [x] 3.1 单测 2 条：计数为 0 不呈现 / 保留 slug 不可被声明
- [x] 3.2 既有市场套件无回归（marketplace 8、taxonomy 14、locale-refetch 9）
- [x] 3.3 生产验证（2026-11-28）：
  - **空档正确**：分面口径（`unlisted=0` 且非 private）下无领域包为 0，线上返回 `unclassified: null` ✅
  - **非空正确**：临时把一条 public 包的 domains 置空后，分面返回 `{slug:"__unclassified__", count:1}`，`?domain=__unclassified__` 精确返回该包，正常领域筛选不受影响（ops 仍 48 条）✅，验证后已恢复数据
  - **重要更正**：早先报的「21/164 包（13%）无领域不可见」是**错误口径**——那 21 个全部是 `visibility=private`，被分面正确排除，本来就**不该**出现在公开分面。功能本身正确，是我统计时把「全部在架」当成「分面可见」
- [x] 3.4 前端：市场浏览面新增「未归类领域」chip（虚线边框区分于词表 chip，计数取服务端 `facets.unclassified`，不在前端用 total 减——领域是多值轴，求和会重复计数）；`domainLabels` 补该保留 slug 的本地化标签，避免卡片 audience slot 渲染出裸 slug。5 语言文案齐。
  - 策展面的待办高亮**本来就已实现**（`CurateView.tsx` 的 `unclassified()` / `onlyUnclassified` 筛选 + 计数），无需新增

> 注：本 change 的代码在建立 change 之前已随 `gateway/packs.js` 的当次改动落在工作树里（先诊断后补文档）；归档时已确认与规格一致。
