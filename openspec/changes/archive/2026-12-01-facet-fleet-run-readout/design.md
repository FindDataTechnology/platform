# Design

## Context

- 两库：谦面 `facet/fleets-db.js`（fleets: id/owner_email/source_pack_id/console_slug…），壹座 `server/routes/fleets-db.js`（fleets: id/owner_email/source_template(JSON, 含 packId)/console_slug…）。**关联键 = (owner_email, packId)**：facet `source_pack_id` ↔ 壹座 `sourceTemplate.packId`。
- 壹座 `GET /api/fleets/:id/console` 返回 `buildConsoleViewModel` 的 `ConsoleViewModel`——**与谦面 `buildFleetConsoleView` 输出的 block 形状一致**（team/kpi/decisions/orchestration/spend/stream，`state: ready|absent` + `absentReason`）。谦面前端 `ConsoleBody` 已能渲染这些块。
- 跨域通道已 live：`facet/studio.js::createRemoteTrialDeps` 用 `RUN_DOMAIN_BASE_URL` + `FACET_INTERNAL_TOKEN`（`x-facet-token`），prod 已配（`http://10.43.207.210:3100`）。
- 谦面 `createDecision` 0 处——待拍板恒空。运行域才生成决策项。

## Goals / Non-Goals

**Goals:**
- 谦面舰队详情只读回映 壹座 同 (owner,pack) 舰队的运行块。
- 复用同一 ConsoleViewModel 形状；复用现有跨域凭据通道。
- 诚实三态：可读 / 不可达 / 未接入；读不到 ≠ 空 ≠ 运行中。

**Non-Goals:**
- 不写回（不答复决策、不派发、不改运行舰队）；不共享库；不改壹座。

## Decisions

### D1. 关联解析：facet 按 (owner,pack) 在壹座查 fleetId

facet 舰队有 `source_pack_id` 时，调壹座一个**按 pack+owner 列舰队**的只读接口（壹座需提供或已有等价——`GET /api/fleets` 列 owner 的队，客户端按 `sourceTemplate.packId===source_pack_id` 过滤）。拿到壹座 fleetId 后拉 `/console`。无 pack 或查不到 → 未接入。
- 备选（否决）：让壹座推给 facet——增加壹座侧改造与新写路径，破坏"只读"简单性。

### D2. 新模块 `facet/run-domain-client.js`

复用 `RUN_DOMAIN_BASE_URL` / `FACET_INTERNAL_TOKEN`（与 studio.js 同凭据）。提供 `resolveRunFleet({ownerEmail, packId})` 与 `fetchRunConsole(fleetId)`，带：超时（如 3s）、短 TTL 缓存（如 30s，按 fleetId+owner 键）、失败分类（unconfigured / unreachable / timeout / 5xx）。未配 base → 直接 unconfigured，不发请求。

### D3. 合并：组织块留本地，运行块取自运行域

`buildFleetConsoleView({ db, fleet, registry, runClient })`：先造本地组织块（team/orchestration，现状不变）与既有空决策块；若 runClient 解析到壹座 fleetId 且拉到 console，则用其运行块（decisions/kpi/spend/stream）覆盖本地对应块（本地这些本就是 absent）。运行时不可达 → 对应运行块 `absent` + `absentReason` 取 runClient 分类。

形状约束：输出仍是 `ConsoleViewModel`（同一 block 集），前端零改即可渲染。

### D4. 诚实三态（absentReason 分档）

- `run_domain_unconfigured`（未配 base）
- `run_domain_unreachable`（连接失败/5xx/超时）
- `no_run_domain_fleet`（无 pack 或查无对应队）
- 运行域真实无数据时的 `no_open_decisions` / `no_reported_kpis`（既有 absentReason）保留——真空态与读不到措辞不同。
前端 ConsoleBody 的 `EmptyState` 已按 absentReason 取 i18n，补几条文案即可（或复用 generics）。

### D5. 只读硬边界

runClient 只发 GET；代码/单测断言不出现对运行域的 POST/PUT/PATCH/DELETE、不触发派发。

### D6. 注入与降级装配

`facet/index.js` 创建 runClient（env 配置）；`registerFleetRoutes` 接受它并传给 `buildFleetConsoleView`。未配 → 传一个 `unconfigured` 桩。缓存实例挂在 runClient 上（进程内 Map + TTL）。

## Risks / Trade-offs

- [跨域拉取拖慢详情页] → 短超时 + 缓存；不可达时快速 absent，不阻塞页面。可后续加后台预热。
- [关联误判（同 pack 多队）] → 壹座同 owner 同 pack 可能多队；取最近创建/最近活跃一支，或全部列出呈现——本期取"匹配集合里最近活跃的一支"，如实标注关联到的 fleetId。
- [凭据/网络波动] → 分类到 unreachable，页面显式，不崩。
- [壹座接口把 console 路由此前是否鉴权] → 跨域用 FACET_INTERNAL_TOKEN 既有反向用法；确认 console GET 接受该通道（生产已用其 trial 方向，反向读需验证——实现首件事）。

## Migration Plan

- 无 schema 变更。新增模块 + 视图合并。未配 RUN_DOMAIN → 行为退化为现状（运行块 absent「未接入」）。
- 回滚：不注入 runClient 即回现状。

## Open Questions

- **已定（task 0.1 核实结论）**：现有 `x-facet-token` 只是**特定端点**的服务通道（`/api/trial-exec` POST），`INTERNAL_BRIDGES` 是固定身份的路径门（cron/chart/delegation/architect），**没有任何 owner-scoped 的 fleet 读端点**可供 facet 反向使用。因此本变更**包含壹座侧一个只读服务端点**：`GET /api/fleet-run-readout?packId=&owner=`，按 `trial-exec` 同款 `x-facet-token` 时序安全校验，解析该 owner×pack 的舰队并返回与其 `/console` 相同的 `ConsoleViewModel`。这是只读（GET、不写不派发），边界仍守。