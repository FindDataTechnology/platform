# Tasks

## 1. 服务端扇出

- [ ] 1.1 新增 `/api/supply-catalog/search?q=&locale=`：并发查可用面（packs `search`、mcp 工具 `q`、skills、facade、data-anchor），按物种分组返回 `{ groups: [{species, total, items[], unavailable?}] }`。验证：`q=回测` 返回 pack 组有命中，其余组各自计数/不可用标记。
- [ ] 1.2 某物种搜索不可用（无 search 支持/上游失败）→ 该组 `unavailable:true` + 原因，不得静默空。验证：注入 mcp 上游失败，mcp 组标不可读而 pack 组正常。

## 2. 前端「全部」tab 搜索

- [ ] 2.1 `CatalogView.tsx`：tab==="all" 且有 query 时走扇出端点，按物种分组渲染结果（每组标题+计数+可折叠）；无 query 保持现状（导航态）。验证：全部 tab 输入关键词出现分组结果。
- [ ] 2.2 单物种 tab 行为不变（本地过滤 + mcp 工具级兜底）；空结果诚实（「未找到」而非留白）。验证：回归对比。
- [ ] 2.3 五语键位。

## 3. 验收

- [ ] 3.1 真机：全部 tab 搜「回测」「合规」「law」各有跨物种分组结果；搜无匹配词显式 0。
- [ ] 3.2 负例：某物种不可用 → 该组标不可读；其余组不受影响。
- [ ] 3.3 性能：一次扇出，非前端 N 次串行请求。