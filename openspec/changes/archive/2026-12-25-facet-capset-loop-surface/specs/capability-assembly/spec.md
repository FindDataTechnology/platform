# capability-assembly — 能力闭环可观测与巡检接线（facet-capset-loop-surface）

## ADDED Requirements

### Requirement: 能力闭环归因只经共享 lib/capability-loop.js 读取

`facet capability attribute|propose`、指标 collector、HTTP 读面与巡检 MUST 共用 `lib/capability-loop.js` 的 `readCapabilityLoop`：与 `facet work` 同 root/space/store 解析，读同一 work book 的 tasks/evidence/ledger 与同一 capability catalog，再调同一内核 `capabilityAttribution` / `proposeCapabilityRevisions`。CLI 输出字段 MUST 保持 `ok/root/space/backend/packsDir/packs/skipped/attribution`（`attribute`）与追加 `proposals`（`propose`）不变。

#### Scenario: CLI 改调共享库后输出不回退
- **WHEN** 按旧方式运行 `facet capability attribute` 与 `propose`（含 `--root/--space/--packs-dir/--since/--until`）
- **THEN** 归因 totals、能力条目与草稿 id 与旧实现一致；`test/capability-verify-loop.test.mjs` 全绿；空 work root 仍返回零 totals 而非报错

#### Scenario: 共享读取透传窗口并产出草稿
- **WHEN** 以注入 store 的 work book（3 张同快照失败卡 + alpha/idle 目录）调用 `readCapabilityLoop({since,until})`
- **THEN** 返回 `schema="capability-loop/1"`、窗口内 `totals.snapshots=3`、`proposals.count=2`，每条草稿 `status="draft"` 且 `requiresHumanApproval=true`，`generatedAt` 透传

### Requirement: capability-loop 指标 collector 与本体登记

`builtinRegistry` MUST 注册 `capability-loop` collector（layer `L4-outcome`），发出 6 个 `capability.*` 指标并在 `lib/facet-metric-ontology.js` 声明实体 `capability_loop`、6 条 wired 指标与 `measures` 关系（ontologyCoverage 无 missing/stale）。`capability.acceptance_pass_rate` 在 `executions=0` 时 MUST 为 `null`（不写 0）；读取 work book 失败时 collector MUST 为 `status="error"` 且不发出任何指标。

#### Scenario: 六指标与本体一致
- **WHEN** collector 读到 snapshots=5、executions=4、pass=3、成本偏离 1 高估+1 低估、权限排除 2、草稿 3
- **THEN** 发出的 6 个指标值为 `5/4/0.75/2/2/3`，unit 与 direction 与本体声明一致，`ontologyCoverage` missing 为空

#### Scenario: 无执行与读失败都不造假 0
- **WHEN** 归因 executions=0；或 collector 的 reader 抛错
- **THEN** 前者 `capability.acceptance_pass_rate=null`；后者 collector `status="error"`、`metrics={}`、`flattenMetrics` 无该 collector 键

### Requirement: GET /api/capability/loop 只读读面

facet 服务 MUST 提供 `GET /api/capability/loop?days=N`（`days` 钳制到 1..90，非数字回落 7），用 `resolveUser` 鉴权（匿名 401）、带 CORS 读头与 `Cache-Control: no-store`。可读时返回 200 `{ok:true,schema:"capability-loop-api/1",days,since,until,attribution,proposals,...}`；读不到 work book 时 MUST 返回 503 `{ok:false,error:"capability_loop_unreadable",detail}` 且不携带 attribution/proposals。

#### Scenario: 匿名请求 401 且不读库
- **WHEN** `resolveUser` 返回 null 请求该路由
- **THEN** 返回 401 并含 loginUrl，注入的 readLoop 未被调用

#### Scenario: 可读 200 与 days 钳制
- **WHEN** 已登录请求 `days=30`（或 `days=999`、`days=abc`、缺省）
- **THEN** 200 展平载荷含 attribution/proposals/packs 且 `days` 分别为 30/90/7/7，`since=until-days*24h`，`until` 由注入 now 给出

#### Scenario: 读不到 work book 返回 503
- **WHEN** readLoop 抛错
- **THEN** 503 `ok=false`、`error="capability_loop_unreadable"`、detail 含原始错误信息，响应无 attribution/proposals 键

### Requirement: 观测看板能力装配自迭代闭环面板

`facet/web/public/observability.html` MUST 含「能力装配自迭代闭环（L4）」面板：fetch `api/capability/loop?days=7`，渲染 6 张 KPI 卡、能力归因明细表与修订草稿列表（标注「人批 + 独立复核」），并入 `refreshAll()` 与 60s 定时刷新；失败 MUST 在 `#caperr` 显示错误；内联脚本 MUST 可编译。

#### Scenario: 面板元素与刷新接线齐全
- **WHEN** 读取 `observability.html`
- **THEN** 包含 `#cap-snaps/#cap-execs/#cap-drafts/#capCards/#capTable/#capProposals/#caperr`、`fetch("api/capability/loop?days=7", { cache: "no-store" })`、`refreshCapability` 并入 `refreshAll`、`setInterval(refreshCapability, 60000)`，内联 `<script>` 用 `new Function` 编译不抛错

#### Scenario: 读取失败走错误提示而非静默
- **WHEN** `/api/capability/loop` 返回 `ok:false`
- **THEN** 前端 `throw` 并在 `#caperr` 渲染「读取 /api/capability/loop 失败：…」

### Requirement: drive 巡检接入 capability-loop 草稿告警

`scripts/tide-drive.mjs` 每拍 MUST best-effort 调用 `capabilityLoopPatrol`（默认 `readCapabilityLoop` 近 7 天窗口）；有草稿时打印具名行并落 `wave_events(kind="drive.capability_loop_alarm")`，草稿 id 集合不变 MUST 静默、变化 MUST 再 emit 一次，`capabilityLoopEventSql` MUST 原子去重（sqlite `IS NOT` / PG `IS DISTINCT FROM ...::jsonb`）；无草稿或 dryRun MUST 不 emit；巡检抛错 MUST 只 warn 不中断本拍派发。

#### Scenario: 首拍告警、同集合静默、集合变化再告警
- **WHEN** 注入 work 读数含两份草稿，首拍无历史告警行
- **THEN** `action="print-and-emit"`、`emit` 一次且 detail 只含草稿身份（无时间、无 generatedAt）；下一拍历史行 detail 相同 → `action="silent"` 不 emit；新增一份草稿 → 再次 emit

#### Scenario: clean 与 dryRun 都不落告警行
- **WHEN** 归因无草稿；或 `dryRun=true`
- **THEN** 前者 `action="silent"`；后者 `action="print-only"`，两者 `emit` 均未被调用

#### Scenario: main 接线与失败只 warn
- **WHEN** 检查 `scripts/tide-drive.mjs` 源码与 event SQL
- **THEN** 存在 `capabilityLoopPatrol({ dryRun, ... })` best-effort try 块与 `capability-loop patrol failed (best-effort)` warn；sqlite SQL 含 `IS NOT '…'`、PG SQL 含 `IS DISTINCT FROM '…'::jsonb`