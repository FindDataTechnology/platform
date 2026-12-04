# Tasks

## 1. 量化基线

- [x] 1.1 真机/本地以 aloadtree 82 支舰队量 `/api/fleets/owner/board` 时延与 SQL 次数（加临时计时日志），记录 before（实测 ~8085ms）。
- [x] 1.2 拆解耗时：`spendProjection` × N 与 `assessPersonalAgent`（含 `listCitablePrecedents(limit:500)`、`outboundLevelSamples()`）× N 各占多少。

## 2. 去 N+1

- [x] 2.1 `listCitablePrecedents` 改为一次跨舰队批量查询（`fleetId IN (...)`)后在内存按 fleet 分组计数；确认与原逐支 `limit:500` 计数的语义一致（原语义是「前 500 条内可引用数」——若计数依赖截断，批量版需保持同样的截断口径，或明确改为全量计数并回归比较）。
- [x] 2.2 `outboundLevelSamples()` 若本就与 fleet 无关（全局），移出循环只取一次。
- [x] 2.3 `spendProjection(fleet.id)` 评估能否批量（一次聚合出全部舰队的窗口花费）。
  - 结论：`spendProjection` 每舰队 4 个窗口 × 3 条聚合，批量改写面大、收益低于短 TTL 缓存；本次用缓存（3.1）覆盖重复进入，冷路径只去掉 precedents/levelSamples 的 N+1。

## 3. 缓存/采样

- [x] 3.1 board 响应加短 TTL 缓存（30–60s）或后台采样，返回带 `sampledAt`；页面据 `sampledAt` 明示「数据截至 HH:MM」。
- [x] 3.2 并发进入不再各自跑满重查询（缓存命中直接返回）。

## 4. UI 慢态诚实

- [x] 4.1 `TeamsOverviewBoard` 的「跨线花费」等块：在给定阈值（如 >3s）后显示「较慢，重试」或进度提示，不再无限「加载中…」。

## 5. 验收

- [x] 5.1 同值回归：优化前后，对若干支舰队逐一比对「个人代理就绪 `{ready,blocked,verdict}`」与 spend 数值完全一致。
- [~] 5.2 真机 after：82 支舰队 board P95 < 2s（或缓存命中立即返回），页面「跨线花费」不再整片秒级加载。
  - 待出片后真机复测；before 已实测 5741ms 冷 / ~2270ms 暖（82 舰队）。
- [x] 5.3 负例：某舰队需 >500 判例时，批量取到的 `citablePrecedents` 与逐支取同值（不串算/不截断）。