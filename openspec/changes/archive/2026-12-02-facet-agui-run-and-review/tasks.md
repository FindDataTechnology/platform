# Tasks

> 基座 = `origin/main`（已含 `facet-fleet-run-readout` 只读回映、`console-cards`）。本变更只做增量：AG-UI 生命周期流、受控写回、A2A 成员、锚点评审。

## 0. 前置核实（已并入 main）

- [x] 0.1 `facet-fleet-run-readout` 已在 origin/main 落地（`facet/run-domain-client.js`、`GET /api/fleets/run-readout`、`overlayRunBlocks`）。本变更在其上扩展，不再另建读面。
- [x] 0.2 运行域无 AG-UI server（仅 `gateway/zhiyu` 客户端连外部 agent；舰队 run 走 WS broadcast）——故新增一个只读 SSE 适配端点，非薄封装。
- [x] 0.3 平台舰队决策状态机在 `/:id/decisions/:itemId/:op`，与外部座位的 AG-UI resume 不相通——故写回复用该状态机 + 窄服务鉴权，不造第二套。

## 1. 运行域：AG-UI 生命周期流（只读）

- [x] 1.1 新增 `server/routes/fleet-bridge.js`：`GET /api/fleet-bridge/stream?owner=&packId=`，`x-facet-token` 时序鉴权，`db.findFleetByTemplate` 解析，成员 run 事件 → `RUN_STARTED/RUN_FINISHED/RUN_ERROR`（`memberId` 打标、心跳、断连清理）。`test/fleet-bridge-stream.test.mjs` 断言只注册 GET、无写动词。
- [x] 1.2 与 `translateAguiEvent` 词汇对拍（同词汇、反方向）；内容帧（TEXT/TOOL）需运行域 tap，已记 design，不在本变更。

## 2. 谦面：客户端 + 流代理 + 降级

- [x] 2.1 扩展 `facet/run-domain-client.js`：`answerDecision`/`setState`/`streamUrl`/`openStream`/`resolveFleetId` + `validateSelections`；未配零请求、失败分类。`test/facet-run-interaction.test.mjs` 覆盖。
- [x] 2.2 `GET /api/fleets/:id/stream`（facet）代理 AG-UI SSE 到登录 owner；linked 才有，手动队 409。
- [x] 2.3 诚实降级沿用既有 `overlayRunBlocks` 的 `run_domain_unconfigured|unreachable|no_run_domain_fleet`；运行域全停组织面仍可读。

## 3. 受控写回（答复）

- [x] 3.1 谦面把运行域待裁决项呈现为可答决策（`decisionId` + `options` 经 run-readout ConsoleVM 带入），不本地裁决。
- [x] 3.2 答复转发运行域既有决策路由，运行域为真源，不本地乐观置态；失败 400/502。
- [x] 3.3 窄服务鉴权：`serviceOwnerFor`（`x-facet-token`+`x-facet-owner`，动词白名单=答复/start/pause PATCH），`requireOwnedFleet` 强制 `fleet.ownerEmail===owner`，审计 `facet-owner:<email>`，`x-facet-idempotency-key` 有界重放缓存（同键不双写）。

## 4. 启停

- [x] 4.1 active→运行域 `POST /:id/start`，paused→`PATCH /:id {state:paused}`；白名单外（execute-now/派发）不认领，返回错误。

## 5. A2A 成员

- [x] 5.1 facet `fleet_members` 加 `target_kind/target_id`（幂等 ALTER），`buildStructure` 从模板 `target` 落地；`buildFleetConsoleView` 对 A2A 成员呈现 `a2a{ref,health:"unknown",lastCheckedAt:null}` + `statusReason:a2a_health_unavailable`，绝不显示在线。健康真源在 fd-mcp-registry，尚未接线（honest unknown）。

## 6. 锚点评审

- [x] 6.1 答复可带 `selections:[{quote,comment}]`，`validateSelections` 校验后折进决策 note，随交付段回喂下一回合；无 selections 等价既有答复。
- [x] 6.2 空 quote → 「原文已变更」拒绝；超字节上限拒绝，不静默截断。

## 7. 总集/真机验收

- [x] 7.1 CI：`test/fleet-bridge-stream.test.mjs`、`test/facet-run-interaction.test.mjs`、`test/facet-run-readout.test.mjs` 全绿。**2026-12-02 核实：公开 CI 19/19 绿。**
- [x] 7.2 出片 + 部署（fd-build-channel → 公开快照 → relay/ccr → fd-infra-deploy tag bump → ArgoCD）。**2026-12-02 最终：platform+facet 同片滚到 law-bench/platform:sha-2571672（公开快照，ccr digest sha256:5b41d17f，源 paas gitee/main 3c026f24f）；含运行域 buildDecisions 暴露 options、facet DecisionsBlock 选项按钮、答复带 choice；ArgoCD 实证两 pod 均跑该 tag。**
- [x] 7.3 ego 真机：link 舰队 live 帧/答复/启停生效，运行域真值对得上。**2026-12-02 真机（aloadtree）：linked 舰队 情报站集群 live 块连上并收到真实帧（开始运行/运行结束，memberId 未映射到名时显示「未知岗位(m_…)」）；启停双向生效（facet local 与 run-domain DB 一致 active↔paused）；运行域决策选项按钮逐个渲染（批准发布本期晨报/暂缓…），点选项 approve 带 choice=ok 成功落库（state=approved, resolution.kind=approve, choice=ok, by=aloadtree），30s run-readout TTL 后 UI 清空（不乐观置态）；驳回按钮另测成功（state=rejected, kind=reject）。**
- [x] 7.4 ego 真机：拔 RUN_DOMAIN_BASE_URL → 运行块 absent+原因、答复/启停禁用；运行域全停组织面仍可读；确认无派发。**2026-12-02 真机两态：① 未接入运行域的手动队「新团队」：gate 文案「已启用（未接入执行方）：启停与运行域决策答复需接入运行域后可用。」可见、启停按钮 disabled、组织成员可读；② 运行域全停（cheap-7 NotReady 真实故障期间）对 linked 舰队：live 块消失、启停禁用、组织成员仍渲染；facet 全程无派发路径。**

## UI wiring（2026-12-02，facet-agui-run-and-review 前端缺口）

后端 SSE/写回路由早已在产，但 facet web 从未消费 live 流、运行域决策只读、启停只按 busy 门控。本次（分支 `feat/facet-agui-ui-wiring`）补齐：

- `facet/web/src/FleetsView.tsx`：`runLinked` 从 console 视图的 `runDomain.linked` 推导；linked 时用 `EventSource` 订阅 `/api/fleets/:id/stream`，渲染瞬时 `RUN_STARTED/RUN_FINISHED/RUN_ERROR`（带 memberId→岗位名、未知保持未知、心跳由 SSE 注释维持，失败显示「实时流暂不可得」且不影响快照）。
- `facet/web/src/FleetsView.tsx`：运行域决策答复转发 `/api/fleets/:id/decisions/:id/answer`，成功后 `loadDetail` 重读运行域真值（无本地乐观置态），400/502 落错误；启停按钮与答复入口在 `!runLinked` 时禁用并显示「已启用（未接入执行方）」原因。
- `web/src/components/console/ConsoleBody.tsx`：`ConsoleBody`/`ConsoleBlock`/`DecisionsBlock` 增加可选 `onAnswerDecision`（仅 facet 舰队页传入；share 页与壹座 cockpit 不传，保持只读）。
- `web/src/locales/*/common.json`：新增 `console.decisions.approve/reject`（5 语齐）。

## Workflow follow-up

- 归档前跑 `openspec validate --strict`。
- 合入 main 后，facet 与 platform 出片口径照 fd-infra-deploy。
