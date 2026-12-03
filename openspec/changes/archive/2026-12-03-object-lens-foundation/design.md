# Design

## Context

See proposal.md — Why. Constraints that shape this design:

- **三个既有「看板机制」互不复用**：团队 hub（`web/src/components/fleet/TeamsOverviewBoard.tsx`，手写 513 行，四路独立取数）、线看板（`lib/board-adapters.js` 的 catalog×view + `server/routes/boards.js` + `web/src/pages/BoardsPage.tsx`，唯一用户可编排、但只服务 `BOARD_LINES` 五条外部线）、pack console（`lib/console-blocks-spec.js` 六块封闭 + `server/console-blocks/index.js` builder + `web/src/components/console/ConsoleBody.tsx`，是 pack 作者声明、非终端用户编排）。
- **对象层已经有半边**：`member_turn_events` 带 `run_id / parent_turn_id / edge_kind / trace_turn_id`、`fleet_runs` 头表、`toolSpansOf` 的 trace 关联、run detail 的 `artifact_refs`。缺的是 `decision_items` 与 `member_reports` 的 `run_id / turn_id`（见 proposal Impact 的 schema 核对）。所以本 change 不是「造一层对象」，而是**把已有的对象关系补成闭合、再给它一个地址与读面**。
- **clamp 纪律**：`console-blocks-spec.js` / `board-spec.js` 刻意零依赖（网关也 import 它们，不能拉 express/DB）。新注册表必须沿用同一姿态。
- **既有偏好存储是单用户 KV**：`user_preferences(key, value)` 无身份列（`db.js`）。托管拓扑一 cell 一用户使「用户自己的视图」语义成立；本 change 的地址不写偏好，故不受此限。
- **attribution 缝已经带 run 身份**：`resolveAttribution`（`server/fleet-reports.js`）在 `kind: "turn-token"` / `"turn"` 时返回 `turn` 句柄，句柄含 `runId` 与 `turnId`（`server/fleet-runs.js` `begin()`）。escalate/report 两条写入缝都从这里取，**不需要新推断逻辑**。

## Goals / Non-Goals

**Goals:**
- 一个零依赖的 kind 注册表，服务端路由与前端链接同读。
- 一个对象读面，返回摘要 + 邻接边，只投影既有读路径。
- 两条写入缝（escalate、report_status）补 `run_id/turn_id`，旧行留 NULL 且可区分。
- 六个待拍板入口统一指向同一对象地址。

**Non-Goals:**
- View Spec（块类型、group/stage-column/matrix、用户编排看板）——下一刀，只在本 change 留下接线点。
- 不改 `fleet_runs` / `member_turn_events` 的状态机或写路径。
- 不给 `input_requests` 补列（它已有 `turn_id` 与 `escalated_decision_id`，够用）。
- 不为线看板或 console 改变任何契约（它们是消费方，不是本 change 改造对象）。

## Decisions

### D1：注册表是数据，不是框架

`lib/object-kinds.js` 导出一个 `OBJECT_KINDS` 对象，每个 kind 一条：

```
{
  fleet:        { idShape: "fleetId", summary: {title: 60, state: 16}, url: "/fleets/:id", actions: [] },
  run:          { idShape: "runId",   summary: {...}, url: "/fleets/:fleetId/runs/:id", actions: [...] },
  decision:     { idShape: "d_*",     summary: {...}, url: "/fleets/:fleetId?focus=decision:<id>", actions: [...] },
  ...
}
```

- **为什么是对象字面量而不是类/插件**：与 `CONSOLE_BLOCK_SPECS` 同姿态，网关可 import，无副作用；新增 kind = 加一条 + 写一个投影函数（服务端）。
- **actions 只是 data**：`{name, risk, endpoint}`，endpoint 是**既有车道端点字符串**，读面从不调用它。
- **投影在上限内**：`summary` 声明字段与字符上限，读面服务端裁；前端不再各挑字段。

替代方案：把 kind 放进 `packages/core/src/lib/surfaces.ts`。否决——surfaces 是布局注册表（导航/settings tab），对象 kind 是另一条轴，混进去会让「布局预设」多一层无关谓词。新文件更干净，且保持 `lib/` 零依赖姿态。

### D2：读面按 kind 分派到各自既有读路径

`server/routes/objects.js` 一个 `GET /api/objects/:kind/:id`：

```
switch (kind) {
  case "decision": readDecision(req, id)   // db.getDecision + listMembers 取名 + 邻接边
  case "run":      readRun(req, id)        // db.getRun + listRunTurns + runCost
  case "turn":     readTurn(req, id)       // db.getTurnEvent + 父回合 + 子回合
  ...
}
```

- 每个 reader 自己 `requireOwnedFleet` 式作用域检查（沿用 `routes/fleets.js` 的 `requireOwnedFleet`），**读面不发明新的鉴权**。
- 邻接边由 reader 组装：`decision` 的父边 = `{kind:"run", id: item.runId}` 与 `{kind:"turn", id: item.turnId}`；子边 = 该 decision 所引用的 artifact / 注入的下一次回合（若已有 `executed_session_id` 可反查到 run，作为「下游」边，但读不到就降级，不猜）。
- **单边失败不塌面**：每条边 try/catch，失败边 `{status:"unavailable", reason}`。

替代方案：每个 kind 一个 endpoint（`/api/decisions/:id`、`/api/runs/:id`…）。否决——这些端点大多已存在于各自车道，重复造会形成第二份读面；`/api/objects` 是**统一地址的稳定外层**，内部仍调既有函数。

### D3：边补齐在既有写入缝，不在新表

- `decision_items` 加 `run_id TEXT`、`turn_id TEXT`（`ALTER TABLE`，可空）。
- `member_reports` 加 `run_id TEXT`（可空；`turn_id` 对报数非必需，但为对齐也加，留 NULL 即可）。
- 落值位置：
  - escalate（`routes/fleets.js` 的 `POST /escalate`）：`attribution.turn?.runId`、`attribution.turn?.turnId`。
  - report（`POST /report`）：同源。
- 归并（mergeDecisionEscalation）：**不改写既有条目的 run_id/turn_id**——首次关联是事实，后续归并不是新的执行实例。
- **可区分三态**：读面用 `{runRef: "none" | "present" | "unavailable"}` 表达（对应 object-addressability 的「无执行关联」/「有」/「关联已清理」）。判定：`run_id == null` → none；`run_id` 存在且 `db.getRun(run_id)` 存在 → present；存在但 `getRun` 空 → unavailable。

替代方案：新建 `object_edges` 表存任意边。否决——本 change 的边都能从既有列派生；新表会成为第二份真相，且要维护一致性。等 View Spec 出现「用户自定义边」时再评估。

### D4：深链形状 `?focus=<kind>:<id>`

- 选 query 而非 path 段：`/fleets/:fleetId?focus=decision:d_xxx` 不改变既有路由树，`FleetsPage` 只需在 mount 时读一次 `focus`，选中对应对象（现有 `openInspector` / `setDecisionsOpen` 已有能力）。
- 对象地址由注册表 `url` 声明；前端 `web/src/lib/object-links.ts` 用 `objectUrl(kind, id, ctx)` 生成，**不手拼字符串**。
- 直接在新标签页打开：`FleetsPage` 先取 fleet detail，再按 focus 打开 drawer；fleet 不存在 → 「对象已不存在」诚实态。

替代方案：全站 `/objects/:kind/:id` 独立页。否决——本 change 只为统一地址与上下文落位，独立对象页是下一刀（View Spec 宿主）的自然产物；现在做会引入一个没有内容的页面。

### D5：不改线看板 / console 的契约，只让它们可选复用注册表

- 线看板 `view` 的 `blockId` 与 console 的块 id 保持不动（它们是渲染契约）。
- 只把「对象地址」抽成公共工具：将来 View Spec 的块引用对象时，用 `objectUrl` 生成链接，而不是各块自造。

## Risks / Trade-offs

- **[旧行无法回填]** → 历史 decision/report 的 `run_id` 为 NULL，读面显示「无执行关联」。可接受：伪造关联比缺失更危险；回填只对能从 `source_session_id → turn event` 唯一反查的行做（迁移脚本里显式判唯一，非唯一一律留 NULL）。
- **[read 面成为热点]** → `/api/objects` 每个 kind 一次调用。缓解：读面只查单对象 + 邻接边，不做列表聚合；邻接边查询全部有索引（`run_id`、`turn_id` 已有或同步建索引）。
- **[深链与权限漂移]** → 深链可分享给无权用户。缓解：读面与宿主页都做 owner 检查，无权 → 403 + 诚实态；不缓存跨用户。
- **[attribution 未命中]** → escalate/report 在 `kind: none/ambiguous` 时本就拒绝写入，故「无 run 关联」主要来自旧行与 a2a 派生来源（报数）。读面 `none` 状态覆盖。
- **[注册表与前端漂移]** → 新增 kind 若前端不认，降级为不可寻址（spec 已要求）。额外用一条单测断言：注册表导出的 kind 集合 = 服务端 reader 分派的 kind 集合。

## Migration Plan

1. 落 `lib/object-kinds.js`（零依赖）+ 单测。
2. `fleets-db.js` 加两表各两列 `ALTER`（幂等 try/catch，沿用既有模式）。
3. 写入缝落值（escalate、report）+ 单测（有 turn 时落值、归并不改写、无 turn 时 NULL）。
4. `server/routes/objects.js` + 注册到 `server.js`（在 `/api/fleets` 之后，避免路由遮蔽）。
5. 前端 `object-links.ts` + `FleetsPage` focus 解析 + 六个入口改链接 + 一个对象摘要组件。
6. 验收：从 hub 卡片、经营坞徽章、待办页、驾驶舱横幅分别打开同一条拍板，落到同一地址、同一摘要；直接在新标签页打开深链可用；旧行显示「无执行关联」。
7. 回滚：前端入口改回原链接即可；列加法无需 down-migration（可空列留 NULL 无害）；读面路由可整体关掉（env 或路由摘除），不影响既有车道。

## Open Questions

- 注册表的 `agent` / `deployment` / `artifact` 三个 kind 的首版投影字段，是否需要在实现时对照其车道读面收敛？——可在 apply 时按车道既有读面定，不改变本 change 的契约。
- 线看板与 console 是否在本 change 内就改用 `objectUrl` 生成深链，还是等 View Spec 一起改？——倾向只在本 change 改「团队面六入口」，其余留给下一刀（避免碰到线看板 e2e 的既有断言）。