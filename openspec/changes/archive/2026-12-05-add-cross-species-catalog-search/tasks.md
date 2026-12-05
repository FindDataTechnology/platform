# Tasks

## 1. 服务端扇出

- [x] 1.1 新增 `/api/supply-catalog/search?q=&locale=`：并发查可用面（packs `search`、mcp 工具 `q`、skills、facade、data-anchor），按物种分组返回 `{ groups: [{species, total, items[], unavailable?}] }`。验证：`q=回测` 返回 pack 组有命中，其余组各自计数/不可用标记。 — `searchAcrossSpecies` 纯函数 + `GET /api/supply-catalog/search`；searcher 注入走 `initSupplyCatalog({ searchSearchers })`，实机接线在 `facet/index.js`（skill/mcp 复用 `mcp-catalog` 的 `searchSkills`/`searchTools`，pack 复用 `registry.list({search})`，facade/anchor 在快照上按 `humanText` 的语言槽匹配）。
- [x] 1.2 某物种搜索不可用（无 search 支持/上游失败）→ 该组 `unavailable:true` + 原因，不得静默空。验证：注入 mcp 上游失败，mcp 组标不可读而 pack 组正常。 — 三种形态都是 `unavailable:true`：seam 缺失 `not_searchable`、抛错带原 message、返回非数组 `bad_shape`；测试 `test-cross-species-catalog-search.mjs` 各一条。

## 2. 前端「全部」tab 搜索

- [x] 2.1 `CatalogView.tsx`：tab==="all" 且有 query 时走扇出端点，按物种分组渲染结果（每组标题+计数+可折叠）；无 query 保持现状（导航态）。验证：全部 tab 输入关键词出现分组结果。 — `AllSpeciesSearch` 组件；`fetchCatalogSearch` debounce 200ms，空词直接回导航态。
- [x] 2.2 单物种 tab 行为不变（本地过滤 + mcp 工具级兜底）；空结果诚实（「未找到」而非留白）。验证：回归对比。 — 单物种分支原样未动（`git diff` 仅新增）；三态区分：`groups===null`→「读不到」，零命中→「没有找到与…相关」，某物种 `unavailable`→该组显式「不可读/不支持」。
- [x] 2.3 五语键位。 — `catalog.searchAllPlaceholder` + `catalog.allSearch.{empty,count,groupEmpty,unavailable,unavailableShort}` 进 zh-CN/en/ja/es/fr；`node scripts/check-locales.js` 五语 5323 键全 OK。

## 3. 验收

- [x] 3.1 真机：全部 tab 搜「回测」「合规」「law」各有跨物种分组结果；搜无匹配词显式 0。 — 产线 pod 内实测真数据：回测 pack=8/skill=0/mcp=2/facade=1/anchor=0；合规 pack=5/skill=10/mcp=1；law pack=2/skill=68/mcp=13/facade=1。 浏览器真机（ego，facet.finddatatech.cloud，镜像 sha-9a078b6）：回测 → pack 8 条 / mcp 2 条 / facade 1 条；合规 → pack 5 / skill 10 / mcp 1；law → skill 68 / mcp 13 / pack 2；zzzznomatch → 「没有找到与「zzzznomatch」相关的素材。」；清空回导航态。单物种 mcp tab 仍用原搜索框、行为不变。
- [x] 3.2 负例：某物种不可用 → 该组标不可读；其余组不受影响。 — 单测两条（抛错 + 非数组），路由级一条（injected skill 抛错、pack 正常）。
- [x] 3.3 性能：一次扇出，非前端 N 次串行请求。 — 客户端只发一个 `GET /api/supply-catalog/search`；searcher 都在进程内读已有投影，无额外往返。
