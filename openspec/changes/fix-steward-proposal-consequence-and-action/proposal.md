# Proposal

## Why

待办页的自我承诺是「所有等你处置的事项收在一处：**每条都先说明「批准后会发生什么」，再给动作**」（`InboxPage` 副标题）。但最常见的条目类型 `steward-proposal`（主理人周扫的选货/进化提议）**既不给后果，也没有生效动作**——点「批准所选」只是把一条没人消费的 decision 标成 approved，然后从队列消失。用户以为采纳了，实际什么都不会发生。

2026-12-04 真机取证（ego-browser + `/api/inbox` 全量读，aloadtree 身份）：

- 全量 311 条里 **29 条 `steward-proposal`**，每条 consequence 都是
  `未知条目类型（steward-proposal）——批准行为未定义，请先确认该类型由哪条车道消费。`
  来自 `server/owner-inbox.js:105` 的 `consequenceFor` 默认分支（`switch(itemType)` 无 `steward-proposal` case）。
- 这 29 条**都有** `options: [采纳/驳回]`，于是 UI 渲染出「批准所选」按钮（`InboxPage` 只在 `options.length>0` 时渲染选择框），点击走通用裁决端点 `POST /api/fleets/:id/decisions/:itemId/approve`。
- 该端点 `server/routes/fleets.js:4350` 对任何 `itemType` 走同一 `validateResolution(op, …)`：`approve` 时要求 `body.choice ∈ item.options`，通过即 `transitionDecision(open→approved)`。**没有任何 `steward-proposal` 的 approval 回调**——`grep steward-proposal` 全仓只命中创建点 `server.js:3456` 与一条测试记账，**零消费者**。归档记录 `2026-12-02-optimize-steward-default-agent/tasks.md:35` 也自述「30 条 `steward-proposal` 全为 open，无 apply/approve 路径」。
- 结果：一条「采纳」= 一次 effectively-no-op 的状态迁移。后果不在库，queue 却少一条，用户无从知道「我采纳了，它没落地」。

另有 **12 条无动作但仍显示后果** 的条目（`decision`/`config-change` 等，`actions` 为空数组），同类风险的另一面：说了「批准后…」却没有批准入口。

同一 `consequenceFor` 还有一处**绑错字段**（顺手修，同源）：`config-change` 分支声称「批准后：现役集群导出为模板 → 铸成下一版 → 上架市场」，但真实 config-change 批准回调（`fleets.js` 迭代回路）做的是**铸新版本 + 写轴迭代行**，语义是「重铸当前部署的模板再挂牌」，文案把「现役集群导出为模板」当成事实写死——与实现不完全一致；本变更以实现为准订正文案（见任务 2.2）。

## What Changes

两条原则二选一，逐类型判定，**不允许「有按钮但行为未定义」这个中间态存在**：

1. **能生效的类型** → 给它真正的 approval 回调 + 诚实的后果文案。`steward-proposal` 的 `kind` 决定落地动作：
   - `kind: "market"`（选货提议）→ 批准 = 把候选 pack **安装到运行时**（复用 `installPack(...)`，与 `blueprint-trial.js:334` 同一入口），并把结果（装成功/失败原因）作为回执写回该 item。
   - `kind: "evolution"` / 其它 → 若尚无安全落地路径，**降级为「建议」而非「裁决」**：不给 approve 按钮，只给「知道了/忽略」两个动作，consequence 如实写「此提议仅供知悉，批准不会自动改变现状；若要落地请去 X」。
2. **不能/不该生效的类型**（以及所有 `actions` 为空的条目）→ **不渲染批准按钮**，consequence 换成「仅供知悉，无需处理，或前往 <链接>」的诚实文案。缺 `actions` 绝不能搭一个看起来能点、实则迁移状态的按钮。

同时：`consequenceFor` 的 unknown 默认分支**不再返回可点按钮所依赖的 options**——类型未知时，其 `actions` 也必须为空（目前 unknown 只是文案未知，按钮照出）。

## Impact

- 能力：`owner-inbox`、`fleet` 拍板回路、`steward` 周扫（`optimize-steward-default-agent` 的后续）。
- 文件：
  - `server/owner-inbox.js`：`consequenceFor` 增 `steward-proposal` / `config-change` 文案订正；unknown 分支同时压制 actions（或 `fleetItem` 在 `unknownType` 时不发 approve/select）。
  - `server.js:3456`：`appendDecision` 时给 `steward-proposal` 写 `options`/可落地元数据；或改为写一个专门的「建议」状态而非 open decision。
  - `server/routes/fleets.js:4350` 的 approve 分支：为 `steward-proposal`（market 类）接 installPack 回调；其余类型拒绝 approve（返回 400「此条目不可直接批准，请前往 X」）。
  - `web/src/pages/InboxPage.tsx`：对无 approve 的条目隐藏「批准所选」，渲染「知悉/忽略」。
- 真源与迁移：现有线上**29 条 open `steward-proposal`** 需一次性处置方案（迁移为「建议」状态、或批准时按 kind 执行、或批量关闭并提示重扫），不得静默丢失用户已有上下文。
- 风险：中——触及 fleet decision 状态机与 installPack。需回归：真 `decision`（有回调）仍可批准并送达；`steward-proposal(market)` 批准后 pack 真装进运行时且 `/api/ready`/技能列表可见；未知类型不再出现可点批准按钮。
- 负例自证：构造 `itemType` 未知 + `options` 非空的信封，断言服务端把 `actions` 置空、前端不渲染「批准所选」。
