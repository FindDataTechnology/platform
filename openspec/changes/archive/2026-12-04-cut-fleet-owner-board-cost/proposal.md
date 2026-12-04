# Proposal

## Why

团队总览（智能体团队 → 综合看板）每次进入要等 `/api/fleets/owner/board` 约 **8 秒**，「跨线花费」等块整片「加载中…」。这是一条 N+1 重查询：对 owner 的**每一支**舰队都跑一遍 `db.spendProjection(fleet.id)` **加上** `assessPersonalAgent(...)`，而后者内部又调 `listCitablePrecedents({limit:500})` 与 `db.outboundLevelSamples()`。

真机取证（2026-12-04，ego-browser，aloadtree 身份，82 支舰队）：

- `/api/fleets/owner/board` **8085ms**（`/api/fleets/overview` 1000ms、`/api/fleets/owner/cross-line-spend` 1523ms 对比）。
- 服务端 `server/routes/fleets.js` 的 `router.get("/owner/board")`：`db.listFleets(...).map(fleet => { ... assessPersonalAgent({ ..., citablePrecedents: db.listCitablePrecedents({fleetId, limit:500}).length, levelSamples: db.outboundLevelSamples() ... }) })` —— 每支舰队各拉 500 条判例 + 全量 level samples，82 支即 82× 重查询；最后再返回 `spend: db.spendProjection(fleet.id)`。

代价随舰队数线性放大（owner 舰队只会越来越多），且 `assessPersonalAgent` 大多数字段在坞面行只用来渲染「就绪/阻塞数」两个数——为两个数字各付 500 行查询。

## What Changes

1. **去掉 N+1**：`assessPersonalAgent` 需要的 `citablePrecedents`（数量）与 `levelSamples` 改为**一次批量取**（跨全部舰队一次查询后在内存分组），或在坞面行**不**逐支算「就绪」而是复用既有 `readiness` 端点的缓存投影。目标：单次 board 响应从 O(舰队数 × 500 行) 降到 O(舰队数) 轻量。
2. **board 结果缓存/后台采样**：board 是「看板」读面、非实时强一致。加短 TTL 缓存（如 30–60s）或后台定时采样（类似 cell reporter 的采样），页面读缓存投影；`sampledAt` 透出让 UI 明示「数据截至」。
3. **慢/超时诚实**：若仍超某个阈值，UI 的「加载中」要么显示进度感，要么在给定时间后给「较慢，重试」而非无限转圈。
4. **判据**：82 支舰队下 board 端到端 P95 显著下降（目标 <2s 或由缓存命中即返回），且「就绪/阻塞数」与逐支算的旧值一致（同值回归，不得因优化而漂移）。

## Impact

- 能力：`agent-teams-overview`、`fleet-owner-surface`、owner board 读面。
- 文件：`server/routes/fleets.js`（`/owner/board` 循环）、`server/...` 的 `assessPersonalAgent` 调用形态（批量取 precedents/samples）、`web/src/components/fleet/TeamsOverviewBoard.tsx`（`sampledAt` 展示 + 慢态）。可能新增 board 缓存模块。
- 真源：不改变就绪判定语义与 spend 口径，只改**取数方式**与**缓存时效**；`sampledAt` 必须如实透出。
- 风险：中——触及就绪判定的数据来源，要保证「批量取」与原「逐支取」同值。要回归：旧值 == 新值（跨多支舰队对比）；缓存期内重复进入不再打满；`sampledAt` 可见。
- 负例自证：构造 1 支需 500+ 判例的舰队，确认批量取到的是**同一** `citablePrecedents` 计数（不因跨舰队合并而串算或截断）。
