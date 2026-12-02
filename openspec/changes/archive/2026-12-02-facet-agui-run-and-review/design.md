# Design

## Context

见 proposal.md - Why。影响本设计的关键现有事实（均已读源码/规格核对）：

- **谦面侧**：`facet/fleets-db.js` 持有 fleets/members/edges/decisions；`facet/fleets-routes.js::buildFleetConsoleView` 已产出与壹座同形的 `ConsoleViewModel`（team/kpi/decisions/orchestration/spend/stream 六块，`state: ready|absent` + `absentReason`）。`answerDecision` 只写本地行；PATCH `state` 只改本地行；`createDecision` 0 处——即「决策/运行态在谦面是死的」。
- **运行域侧**：壹座 `server/routes/fleets.js` 有 `POST /:id/decisions/:itemId/:op`（approve/reject/reopen/execute-now）、`POST /:id/start`、成员 `pause/resume`；决策状态机与幂等/守卫齐备。
- **协议已有成熟用法**：`gateway/zhiyu/agui-room-bridge.js::translateAguiEvent` 把 AG-UI 事件翻 overlay，`approvalFromEvent` 从 `RUN_FINISHED.outcome.type==="interrupt"` 抽审批载荷；`gateway/zhiyu/index.js:1087` 走 `/agui/approve` resume。overlay 是 **seq-less 不持久**，审批单独落持久消息——这条纪律本设计直接沿用。
- **在途依赖**：`facet-fleet-run-readout`（1/14）正在建 `(owner,pack)` 关联与只读 ConsoleVM 回映。本变更承接它，并把同一客户端从「快照拉取」扩到「流 + 受控写」。**落地顺序：run-readout 先**。
- **A2A**：`a2a-agent-health` 已有「按节奏刷新、写一次不再复查＝对过去的断言」的契约；registry 侧存健康与采集时间。模板已支持 `existing-a2a` 成员。

## Goals / Non-Goals

**Goals**
- 让谦面对在线舰队呈现 **live 运行流**（瞬时）并让主人**答复决策/启停**真正落到运行域（受控写），仍不跑、不派发。
- 用标准协议表达，不新增第二套语义（AG-UI 事件翻译复用 gateway 既有层；A2A 复用既有健康口径）。
- 离线可读性不退化：运行域全停时组织面 + 快照仍可读，live/写入口如实降级。

**Non-Goals**
- 不实现任意回合派发 / `execute-now`；不做组织编制跨域同步；不搬 plannotator 的 coding-review UI；不引入第二个 AG-UI 解析实现。
- 不改运行域既有决策状态机语义（只复用）；不改 A2A 健康采集节奏（只读它）。

## Decisions

**D1 — 运行域是真源，谦面是 AG-UI 客户端 + 受控写面（不自造端点）**
运行态与决策一律以运行域为准；谦面的本地 `decisions`/`state` 对**已接入**舰队退化为镜像/未用，只在「无执行方的手动队」仍有组织意义。**替代方案**：上一轮设想的 `POST /api/fleet-run-control` 自造写回口——否决：运行域已有决策状态机，AG-UI 的 interrupt/resume 就是「暂停→人裁→续跑」的标准表达，再造一套是并行真源。

**D2 — 钉死 AG-UI 事件子集与版本口径，单适配边界**
谦面只消费既有 gateway 已用的事件词汇：`RUN_STARTED / TEXT_MESSAGE_CONTENT / TOOL_CALL_START|END / RUN_FINISHED{outcome:success|interrupt|error} / RUN_ERROR`。事件翻译复用／对齐 `agui-room-bridge.js` 的映射，不另写。**替代方案**：直接接某个 `@ag-ui/*` SDK 全量事件——否决：仓内既有用法是 0.x 词汇，贸然升 1.0 是漂移源；以「事件词汇 + 契约测试」为边界，SDK 版本在实现时按 gateway 现有依赖对齐并加一条漂移测试。

**D3 — 舰队级 fan-in 放在运行域（一个多路复用端点），不在谦面挂 N 条连接**
运行域 SHALL 提供**一个舰队级 AG-UI 读端点**，在多成员 run 事件上加 `memberId` 标签后多路复用成单流；谦面只维持一条连接。**替代方案**：谦面逐成员解析端点并 fan-in——否决：谦面需知道每个成员端点、管 N 条连接与重连、且排序/背压散在客户端。运行域天然持有成员集合，多路复用是薄包装。

**D4 — interrupt→持久决策→resume：复用运行域决策 id，不做谦面本地裁决**
`outcome.type==="interrupt"` 的审批载荷落成谦面展示用决策项（携带运行域 `decisionId`/run 标识）；答复经 AG-UI resume 送回，运行域执行真实状态转移。谦面 MUST NOT 本地把决策置「已批准」——写后失效缓存、按运行域真值重读。**替代方案**：谦面本地决策表当真源——否决：与「运行态真源在运行域」冲突，会造成两处裁决。

**D5 — 写面白名单：answer_decision + set_state，服务凭据 + owner×pack 归属 + 幂等**
两个动作经运行域既有语义（resume；`start`/`pause`）。凭据沿用 `x-facet-token`（与 trial-exec/readout 同源），但服务凭据可报任意 owner，故运行域 MUST 按 `(owner, packId)` 解析**唯一**舰队并核 `owner_email===owner`，不符 404；审计 actor 记 `facet-owner:<email>`。每个写动作带 `idempotencyKey`，同键重放返回首次结果。resume token 视为单次有效。

**D6 — 诚实三态：live/快照/未接入分档，absentReason 扩展**
沿用 run-readout 的 `absentReason` 词汇并扩展 `run_domain_unconfigured | run_domain_unreachable | no_run_domain_fleet`。live 块独立于快照块：运行域不可达 → live `absent`（原因）+ 快照回填；无 pack → `no_run_domain_fleet` + 答复/启停入口不出现。**关键**：live 失败 MUST NOT 拖垮组织面与快照（「壹座全停仍可读」契约保持）。

**D7 — A2A 成员健康只读且带新鲜度，不在谦面轮询**
谦面读 registry 已采集的 A2A 健康（`lastCheckedAt` + status），超新鲜窗口 → 「健康未知（最近采集：…）」。谦面 MUST NOT 自建轮询（会与 `a2a-agent-health` 的节奏形成第二采集源）。

**D8 — 锚点评审为答复的可选结构化载荷**
答复 envelope 可带 `selections:[{start,end,quote,comment}]`，随答复进运行域决策段并回喂下一回合；无 selections 时行为等价既有答复。约束：字节上限、`quote` 必须能在被评对象中定位（定位不到即拒该锚点，不静默截断）；不引入 plannotator 的编码 review UI，只借「选中原文 + 逐条评论 + 一次回喂」的模型。

## Risks / Trade-offs

- **[AG-UI 版本漂移（0.x vs 1.0）]** → D2 的事件词汇边界 + 一条与 gateway 依赖对齐的漂移测试；版本号在实现时钉死并写注释。
- **[live 流把离线可读性拖下水]** → D6 分档：流失败只影响 live 块，组织面/快照独立。
- **[多成员 fan-in 背压/乱序]** → D3 服务端多路复用 + 事件 `memberId` 标签；瞬时帧可丢（本就不持久），持久事实走快照。
- **[决策双写 / 超时重试]** → D5 幂等键 + 单次 resume token；运行域拒绝二次转移时谦面如实报错。
- **[interrupt 过期 → 孤儿决策]** → 以运行域快照为准周期对账；快照里已消失的决策在谦面标过期，不保留可答入口。
- **[锚点漂移（原文已改）]** → D8 定位不到即拒该锚点并报「原文已变更」。
- **[服务凭据越权]** → D5 owner×pack 归属校验 + 审计；任何放宽成「凭 token 操作任意舰队」的改动视为安全回归。

## Migration Plan

1. **前置**：`facet-fleet-run-readout` 落地（`(owner,pack)` 关联 + ConsoleVM 只读回映）。
2. **运行域加只读舰队级 AG-UI 多路复用端点**（D3），不写、不派发；真机验证多成员事件带 `memberId`。
3. **谦面接 `agui-run-client`**，渲染 live 块；运行域不可达走 D6 降级。
4. **接 interrupt→决策→resume**（D4/D5 答复半边），幂等 + 归属校验 + 审计。
5. **接 set_state**（启停半边）。
6. **A2A 成员健康新鲜度**（D7）。
7. **锚点评审**（D8）。

回滚：不注入 run-client / 不订阅流即退回 run-readout 的快照态；运行域端点可旁路不影响既有 `/console`。每步独立可关。

## Open Questions

> **2026-12-01 apply 核实（任务 0.2/0.3）——两条关键前提被证伪，D3 需重估**：
> 1. **运行域没有 AG-UI。** `rg agui server/ server.js` 零命中；AG-UI 只存在于 `gateway/zhiyu`，且是**客户端**角色（`wrapAguiCallAgent` 连外部 law-bench/ERP 的 AG-UI 端点）。平台自己的舰队 run 经 `server/fleet-runs.js` → `broadcast(...)` 走 **WebSocket**，不是 AG-UI。故「舰队级 AG-UI 端点」不是薄封装，而是一个**新子系统**：把 dsh/WS 的 run 事件翻译成 AG-UI 事件流并做舰队级多路复用。
> 2. **interrupt→resume 的现成实现是给外部 AG-UI 座位、不是平台舰队。** `gateway/zhiyu` 的 `/approvals/:interruptId` → `handleApproval` 走的是 zhiyu 房间 + `ZHIYU_AGUI_AGENTS`；平台舰队的决策状态机是另一套（`server/fleet-decisions.js` + `/:id/decisions/:itemId/:op`，`renderDecisionSegment` 存在、但 `op` 不原生吃结构化批注）。两者不相通。
> **重估选项（需用户定，见会话）**：(A) 在运行域建 AG-UI server 适配层（1.1 变大型、有风险、本机不能跑测）；(B) 谦面直连运行域既有 WS/广播语义（AG-UI 只在已具备的外部 agent 场景用），本变更的「AG-UI」命名与 D2/D3 要改写。在定之前不写 1.x 代码。
> **仍成立的**：决策状态机、start/pause、幂等/归属校验、A2A 健康新鲜度、锚点评审载荷——这些与协议无关，可独立做。
> **依赖版本**：跟随 `gateway/zhiyu` 现有 AG-UI 用法对齐（实现时钉死）。


## Implementation note (2026-12-02, apply)

- **读面**：运行域新增 `server/routes/fleet-bridge.js`（`/api/fleet-bridge/run` 快照 + `/stream` AG-UI 生命周期 SSE，`x-facet-token`，按 `(owner,packId)` 解析）。`ctx.subscribe` 提供进程内订阅缝（broadcast 附加扇出）。谦面 `facet/run-bridge-client.js` 读 + 流客户端，`buildFleetConsoleView` 合并运行块与 live 块，失败诚实 `absent`。
- **写面（偏离 D4/D5 的 AG-UI resume，已按 0.3 发现改正）**：原生舰队没有 AG-UI resume。改为在运行域既有写路由上加**窄服务鉴权分支**（`serviceOwnerFor`：`x-facet-token` + `x-facet-owner`，动词白名单 = 答复决策 / start / pause PATCH，其余方法路径一律不放行），`requireOwnedFleet` 仍强制 `fleet.ownerEmail === owner`，审计记 `facet-owner:<email>`，`x-facet-idempotency-key` 做有界重放缓存。谦面对 linked 舰队把答复/启停转发到运行域；手动队保持本地。
- **锚点评审**：`validateSelections` 校验（空 quote=原文已变更拒绝、超限拒绝），折进决策 `note`（运行域交付段读取），随下一回合回喂。
- **未做**：A2A 成员健康（paas 无 A2A 健康源，属 fd-mcp-registry，需另接）、真机 ego 验收（需出片部署）。
