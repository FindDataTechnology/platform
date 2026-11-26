# Proposal

## Why

用户在壹座里没有任何地方能看见自己的模拟盘。今天能看到的只有「设置 → 连接」的一张贴 token 卡片，
和会话里让模型去调工具。线看板机制（`/boards/:line`，四块、服务端直读、不经模型）对
facet / wanxing / wire / lex 都已建好，**唯独没有模拟交易**——而 `appCatalog.ts` 的注释还明确写着
「wire 卡的聚合徽标包含 `paper-trading`，但它跟 wire 看板没关系」，即它被有意排除过，从未被设计。

数据面已经是现成的：用用户自己的 `fdt_` 令牌直打服务的 REST，`GET /api/v1/accounts`、
`/api/v1/positions`、`/api/v1/orders`、`/api/v1/strategies`、`/api/v1/strategies/{id}/runs`
全部 200（实测）。缺的只是一个按线看板契约读它们的适配器与一张应用卡。

## What Changes

- 新增模拟交易看板 `/boards/paper-trading`，四块（沿用线看板契约）：
  - **概览**（指标）：现金、持仓市值、当日盈亏、运行中的 run 数；
  - **持仓**（列表）：标的 / 数量 / 平均成本 / 未实现盈亏；
  - **订单**（列表）：时间 / 标的 / 方向 / 数量 / 状态 / 成交价；
  - **策略运行**（时间线）：策略名 / 状态 / 最后处理 bar 日 / 最近事件。
- 每块保留到服务原站的深链（订单/策略详情）。
- 凭据态诚实呈现：未连接 → 未连接卡片 + 直达「柏讯·模拟交易」连接卡；上游 401 → 清凭据、
  置未连接、提示重贴 token。
- 单块失败只降级该块。
- 应用中心「柏讯」卡片：把 `paper-trading` 从该卡的**聚合徽标**里保持（它确实是柏讯线的服务），
  但**新增**一块属于模拟交易自己的落点（`BOARD_CREDENTIAL["paper-trading"] = "paper-trading"`），
  使卡片上的「看板」按钮在连上凭据后指向 `/boards/paper-trading`。

## Capabilities

### New Capabilities

- `paper-trading-board`: 模拟交易在壹座内的原生读面——四块内容、凭据态、单块降级、深链，
  以及「渲染不产生模型回合」。

### Modified Capabilities

- `line-boards`: 把「每条已接入产品线有一块线看板」的名单补上模拟交易，并写明它读的是用户自己的
  `fdt_` 令牌（与柏讯/识律同型，不是设备配对型）。

## Impact

- 代码：`lib/board-adapters.js` 新增 `PaperTradingBoardAdapter` 并注册；`web/src/lib/appCatalog.ts`
  扩 `BOARD_CREDENTIAL`；`web/src/lib/connect-panels.ts` 的名单已含 `paper-trading`（无需改）。
- 读面：只用既有 REST，不需要服务端新增端点；`fdt_` 令牌从 `paper-trading-credentials.js` 取。
- 测试：`scripts/test-paper-trading-board.mjs`（node --test，假上游，覆盖四块 + 401 + 单块失败）。
- 边界：只读。看板 MUST NOT 下单、撤单、改策略——动作仍走 MCP 工具（可审计）。
