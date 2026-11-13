# fix-triage-lane-has-no-consumer

## Why

委托策略里有第三档路由 `deputy-triage`（注释写「常务岗只做归并/跟踪/上报，不算裁决（问题单类）」），
设置面也能选它，`DEFAULT_DELEGATION_POLICY` 更把它设为 `infra-ticket` 的默认——**但全仓没有任何
消费方读它**：`decision_queue` 只查 `route='deputy'`，服务端其余读面、前端、MCP 工具一处不提。

实测（用户本人 cell，2026-11-14）：`route='deputy-triage'` 有 **24 条 open**，横跨全部 10 支舰队，
全部是 `infra-ticket`，最老一条提交于 2026-11-10（压了 3 天）。这些条目：
- 不进主人角标（角标只计 `route=owner`，见规格）；
- 不进常务岗队列（队列只读 `route=deputy`）；
- 也没有任何其它车道。

即：**一条声明为「有人负责分诊」的车道，实际上无人可见**。这与本轮已修的
「默认 enabled:false 却把 routine-ops 派给 deputy」是同一类——路由词汇比消费方多一档。

根子在规格与实现的错位：规格只定义「按类别的路由（… → owner 或 deputy）」两档，
`deputy-triage` 是实现里多出来的半档，从没获得消费语义。

## What Changes

给这一档补齐语义（不删它——现网 24 条已在里面，删掉只会让它们更没去处）：

1. `listDecisions` 的 `route` 支持数组，队列一次取两档。
2. `decision_queue` 同时返回 `route='deputy'`（可裁决）与 `route='deputy-triage'`（只可分诊/上报），
   每项自带 `disposition: 'rule' | 'triage'`，并在文本里分开呈现——否则模型会拿 triage 项去
   `decision_resolve`，撞 403 后再退避重试，白烧回合。
3. `decision_resolve` 对 triage 项拒绝并明确指路（`decision_escalate_to_owner`），
   不返回含糊的「beyond delegation mandate」——那条话术会让模型以为是自己越权。
4. 分诊项不计入 deputy 日裁决预算（它没消耗裁决，只是分诊/上报）。

## Impact

- Affected specs: `agent-fleet-decision-delegate`
- Affected code: `server/routes/fleets-db.js`、`server/routes/fleets.js`、`server/fleet-mcp.js`、
  `server/fleet-mcp-hints.js`（拒绝话术）、`scripts/test-fleet-delegation.mjs`
- 行为变化：24 条积压进入常务岗视野；主人角标口径不变（仍只计 owner）。
