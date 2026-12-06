# Tasks

## 1. 数据探查 spike（先做，决定实现形态）

- [x] 1.1 确认是否有统一聚合读面（gateway ops / ready），否则评估 inbox 顶部并发拉 3 源可接受性
- [x] 1.2 确认房间「运行中行」能否轻取（不拉整房间历史）
- [x] 1.3 记录各源口径与刷新节奏；据结果决定 D1 落点与是否需要只读聚合路由

## 2. 聚合视图

- [x] 2.1 `NowView` 组件：三桶（在跑/等我/卡住）+ 计数 + 要点 + 截至时间
- [x] 2.2 落点：待办 inbox 顶部区块（或按 spike 结论选面）
- [x] 2.3 每桶独立降级；全空解释性空态；点桶进对应面

## 3. 数据接线

- [x] 3.1 在跑：fleets 活跃计数（+ 房间运行中行，若轻取可行）
- [x] 3.2 等我：inbox 等你 + fleets openDecisions
- [x] 3.3 卡住：fleets failing/budgetPressure + inbox lane errors
- [x] 3.4 短缓存 ~30-60s，进入面才拉

## 4. 验证

- [x] 4.1 `tsc`/`biome` 通过；ego 真机：三桶渲染、截至时间、单源失败降级、点进跳转
- [x] 4.2 e2e：聚合渲染、降级、空态 — `e2e/unify-run-now-view.spec.js`（CI 待确认）
