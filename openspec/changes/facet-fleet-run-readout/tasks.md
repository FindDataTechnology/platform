# Tasks

## 0. 前置核实（决定是否含壹座只读端点）

- [x] 0.1 核实结论：现有 x-facet-token 仅 `/api/trial-exec` 服务通道 + 固定身份 bridge，**无** owner-scoped fleet 读端点。故本变更含壹座只读端点 `GET /api/fleet-run-readout?packId=&owner=`（x-facet-token 时序安全，复用 buildConsoleViewModel，返回同 ConsoleViewModel）——见 design Open Questions。

## 0b. 壹座只读端点（来自 0.1）

- [x] 0b.1 新增 `server/routes/fleet-run-readout.js`（`createFleetRunReadoutRoutes`）：`GET /api/fleet-run-readout?packId=&owner=`，`x-facet-token` 时序安全校验（缺/错 401）；按 (owner, packId) 找该 owner 的舰队（`sourceTemplate.packId===packId`，多队取最近活跃一支），复用 `buildConsoleViewModel` 返回 `ConsoleViewModel`；找不到 → 404 `no_fleet`。**只读 GET，不写不派发**。在 `server.js` 装配。
- [x] 0b.2 单测：无/错 token → 401；无匹配 → 404；有匹配 → 返回 console（数字对得上）；**断言该路由无任何写/派发调用**。

## 1. 跨域只读客户端

- [x] 1.1 新增 `facet/run-domain-client.js`：读 `RUN_DOMAIN_BASE_URL`/`FACET_INTERNAL_TOKEN`；`resolveRunFleet({ownerEmail, packId})` → 壹座 fleetId|null；`fetchRunConsole(fleetId)` → ConsoleViewModel|null。带超时(3s)+短TTL缓存(30s)+失败分类(`unconfigured|unreachable|timeout|http_5xx|not_found`)。未配 base → unconfigured 不发请求。
- [x] 1.2 单测：未配 base→unconfigured 零请求；拉取失败分类正确；缓存命中不发二次请求；成功返回 console。

## 2. 视图合并（组织本地 + 运行块取运行域）

- [x] 2.1 `buildFleetConsoleView` 接受 `runClient`：先造本地组织块（team/orchestration 不变）+ 本地空决策块；若解析到壹座 fleetId 且拉到 console → 用其运行块(decisions/kpi/spend/stream)覆盖对应块；不可达 → 运行块 absent + 分类 absentReason(`run_domain_unconfigured|run_domain_unreachable|no_run_domain_fleet`)。
- [x] 2.2 形状仍是 `ConsoleViewModel`（同 block 集），前端零改。
- [x] 2.3 单测：可达有数据→运行块来自运行域数值吻合；不可达→absent+正确 reason；无 pack→no_run_domain_fleet；组织块始终本地。

## 3. 装配 + 只读边界

- [x] 3.1 `facet/index.js` 创建 runClient（env）并注入 `registerFleetRoutes`；未配传 unconfigured 桩。
- [x] 3.2 断言 runClient 只发 GET（代码审 + 单测：无 POST/PUT/PATCH/DELETE、无派发调用）。

## 4. 验收（真数据 + 真浏览器）

- [x] 4.0 真机发现：网关 cell-proxy catch-all 先把机器调用 401 掉（正确 token 也 401）。新增 `gateway/run-readout-door.js`（token 先验、owner 只认 RUNNING cell、无默认 cell、未运行=503）+ 挂到 catch-all 之前 + `AUTH_EXEMPT_PREFIXES` 加 `/api/fleets/run-readout` + auth spec 两行；门契约测试 5 条。
- [ ] 4.1 真机：壹座有一支同 (owner,pack) 且有回合/待拍板的队 → 谦面对应队详情显示同样待拍板数/最近汇报（与壹座 console 数字对得上）。
- [ ] 4.2 真机：拔掉 RUN_DOMAIN_BASE_URL（或壹座不可达）→ 谦面运行块显示「运行态暂不可得/运行域不可达」，非 0 非「运行中」。
- [ ] 4.3 真机：无 pack 的手动谦面队 → 「未接入运行域」。
- [ ] 4.4 负例：确认回映全程未对壹座产生任何写/派发（查壹座侧无新增回合/决策变更）。

## Workflow follow-up

- 归档：`openspec archive facet-fleet-run-readout`（先 sync delta 到 `openspec/specs/`；含新能力 `facet-run-readout` 与 `facet-fleet-plane` 修改）。