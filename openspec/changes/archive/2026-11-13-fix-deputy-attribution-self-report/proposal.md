# fix-deputy-attribution-self-report

## Why

常务岗（决策代理）上线后**一条裁决都没有产出**。2026-11-13 真机排查：三个常务岗回合
（个人幕僚团 / 电商 / 本体建设）调 `decision_queue` 全部被服务端 409 拒绝，原因是
`several rounds are in flight (...) — the runtime's live preset cannot tell which post is reporting`。
模型据此诚实地报「零裁决」，并把整轮用来退避重试——一轮烧掉 480 秒。

根因是**上一轮并发修复只修了一半**：`fix-report-attribution-concurrency`（2026-11-12）
把「岗位坐标随成员私有 patch 的 header 进来、由中继逐请求塞进 `__fleetIdentity`、
服务端三关校验后作为归属第一优先级」这条通道接到了 `report_status` 与
`dispatch_post` 上，**但 deputy / auditor / escalate 这五条同样按岗授权的路由一处都没接**：

- MCP 侧：`toolDecisionQueue()` 连参数都不接（`decision_queue: return await toolDecisionQueue();`），
  `decision_resolve` / `decision_escalate_to_owner` / `auditor_submit_verdict` 走
  `bridgePost(path, body)`——body 里没有 `selfIdentity`；中继明明已经把它塞进 `args`，
  到了工具里被整条丢弃。
- 服务端侧：`/deputy/queue`、`/deputy/resolve`、`/deputy/escalate-to-owner`、
  `/auditor/verdict`、`/escalate` 五处调用 `resolveAttribution` 时都没传
  `req.body?.selfIdentity`，只有 `/report` 与 `/dispatch` 传了。

于是这五条路由只剩「唯一在飞回合 / 唯一运行中任务」两个信号。委托策略是**逐舰队**的，
9 支舰队各一个常务岗、节奏错开在 `:05…:55`，**同时有两轮在飞是常态而非异常**——
这些路由因此在结构上永远走不通，而不是偶发失败。这正是本仓已经吃过的同一类错误：
把一个只在单并发假设下成立的信号当成恒真。

## What Changes

1. **MCP 侧收成单一咽喉**：`server/fleet-mcp.js` 里所有回服务端的 POST 一律经
   `bridgePost(path, body, rawArgs, {timeoutMs})`，身份在**这一个函数**里由
   `withSelfIdentity(body, rawArgs)` 注入；`toolReport` / `toolEscalate` / `toolDispatch`
   原有的三处独立 `fetchWithTimeout` 一并并入。这样「新增一条回服务端的能力」不再可能
   漏掉身份——漏掉它的写法在这个文件里已经不存在。
2. **`withSelfIdentity` 作为纯函数进 `server/fleet-mcp-hints.js`**（与 `selfIdentityFrom`
   同处，该文件就是为「被单测 import 而 fleet-mcp.js 顶层 connect 进不去」而存在的）。
3. **服务端五条路由转发自报身份**：`selfIdentity: req.body?.selfIdentity ?? null`
   加进 `/escalate`、`/auditor/verdict`、`/deputy/queue`、`/deputy/resolve`、
   `/deputy/escalate-to-owner` 的 `resolveAttribution` 调用。
4. **守卫**：`scripts/test-fleet-deputy-attribution.mjs`
   - 纯函数：注入的身份进 body、无身份时 body 不多出键、调用方伪造的同名键被覆盖不了；
   - **源码级单一咽喉守卫**：`server/fleet-mcp.js` 中不得再出现 `fetchWithTimeout(`
     直呼（只允许 `bridgePost` 内部一处），且每个 `bridgePost(` 调用点必须把 `args` 传进去。
     先证明能红（临时加一处直呼 ⇒ 用例失败）。

不改的东西：归属优先级顺序（自报 > 在飞回合 > 运行中任务 > 本回合 preset）、
三关校验（pair 存在 / fleetId 一致 / persona 归一一致）、不能唯一命中时的诚实拒收纪律。

## Impact

- Affected specs: `agent-fleet-decision-delegate`（常务岗以受约束工具面裁决）
- Affected code: `server/fleet-mcp.js`、`server/fleet-mcp-hints.js`、`server/routes/fleets.js`、
  `scripts/test-fleet-deputy-attribution.mjs`（新）
- 行为变化：并发下常务岗能读到队列并裁决；非常务岗调这三件工具仍按 403 拒绝，
  不受影响（拒绝话术先于归属，未改）。
