# Design

## Context

See `proposal.md` - Why. 现成事实与判据：

| 事实 | 判据 |
|---|---|
| 已有四块适配器 | `lib/board-adapters.js`：`FacetBoardAdapter` / `WanxingBoardAdapter` / `WireBoardAdapter` / `LexBoardAdapter`，`fetchBlocks(ctx)` 返回 `{connected, blocks[]}` |
| 块契约 | `block = {id, type: metrics|list|timeline, tab, title, data, error?, actions?, links?, href?}`；页签由 `tab` 派生（`tabsOfBlocks`） |
| 凭据取法 | `deps.liveToken(email, REF)`；401 → `deps.markInvalid(email, REF)` 并返回 `unconnected()` |
| 未连接落点 | `connectPath: connectPathForRef(ref)` → `/settings/connections?panel=paper-trading`（该 panel 已在 `CONNECT_PANELS` 名单里） |
| `fdt_` 令牌可读 REST | 实测 `GET /api/v1/accounts`、`/api/v1/strategies` 均 200（Bearer `fdt_…`） |
| 边界：看板不产模型回合 | `line-boards` 既有 requirement「看板渲染 MUST NOT 触发模型回合」 |
| 卡与看板的映射 | `BOARD_CREDENTIAL = {facet, wanxing, wire, lex}`；`hasBoard(id)=Object.hasOwn(BOARD_CREDENTIAL,id)` |

## Goals / Non-Goals

**Goals**
- `/boards/paper-trading` 用用户自己的 `fdt_` 令牌读出真实账户、持仓、订单、运行。
- 未连接/401/单块失败三种降级与既有线看板逐字一致。
- 看板不写下单，所有写动作仍走 MCP 工具。

**Non-Goals**
- 不在看板上做下单/撤单/启停策略（越权面，且会与「动作经提案与审批」的既有纪律冲突）。
- 不做 K 线/图表（服务 SPA 已有；避免第二份实现）。
- 不改服务的 REST 形状。

## Decisions

### D1 四块的内容与来源端点

| 块 | type | tab | 端点 | 字段 |
|---|---|---|---|---|
| 概览 | metrics | overview | `GET /api/v1/accounts`（取活跃账户）+ `/api/v1/accounts/{id}/summary`（若存在）+ `/api/v1/accounts/{id}/daily-pnl` | cash、持仓市值、当日盈亏、运行中 run 数 |
| 持仓 | list | positions | `GET /api/v1/accounts/{id}/positions` | symbol / quantity / avg_price / unrealized |
| 订单 | list | orders | `GET /api/v1/accounts/{id}/orders?limit=…` | ts / symbol / side / quantity / status / avg_fill_price |
| 策略运行 | timeline | runs | `GET /api/v1/strategies`，对每个有活运行的策略取 `/api/v1/strategies/{id}/runs` | strategy / status / last_bar_date / last event |

活跃账户取法：与壹座其它读面一致——服务侧「该用户的账户列表」的第一个，或在列表里选 `venue`
排序稳定者；**不硬编码账户 id**。若用户有多个账户，概览块顶部注明「当前账户：<name>」，
深链指向服务 SPA 的对应页。

- 备选：一次端点聚合（新加 `/api/v1/board`）。否决：服务不该为某个客户端做定制端点；四块的
  既有 REST 已足够，且分块请求天然支持「单块降级」。

### D2 凭据与降级

完全沿用 `WireBoardAdapter`/`LexBoardAdapter` 的形状：
`liveToken(email, "paper-trading")` → 无 token ⇒ `unconnected("not_connected")`；
任一请求 401 ⇒ `markInvalid(email,"paper-trading")` 后整页 `unconnected("expired")`；
非 401 失败 ⇒ 只该块 `error`，其余照常。`timeoutMs` 与其它适配器同（20s）。

### D3 卡片与看板的映射

`BOARD_CREDENTIAL["paper-trading"] = "paper-trading"`。应用中心新增一张「模拟交易」卡（品牌归属
柏讯线，但**独立成卡**，理由：它有自己的凭据与自己的看板，混进柏讯卡会让「柏讯看板」的凭据
判断被模拟交易 token 污染——`appCatalog.ts` 注释已经记过这个坑）。

- 备选：挂在柏讯卡上、用 `paper-trading` 凭据开门。否决：一处聚合徽标只能表达一个状态，
  而柏讯（PKCE）与模拟交易（粘贴 `fdt_`）是两条完全不同的凭据生命周期。

### D4 只读边界写进 spec 而不只是注释

看板适配器**没有** `actions`（`actions` 是 proposals 的入口）。本看板所有块都不带 `actions`，
spec 里明文写「看板 MUST NOT 下单/撤单/启停策略」。这样 5.x 的自测可断言零 actions。

## Risks / Trade-offs

- **每次打开看板 4~6 个上游请求** → 与既有三块看板同量级；并发发出、单块 timeout 独立；
  可接受。
- **多账户用户的「哪个账户」** → 明示当前账户名 + 深链；不静默选一个。
- **服务 REST 变化** → 适配器集中在 `fetchBlocks` 内，端点常量集中；配套 `node --test` 用假上游
  钉住形状，真上游验收放 task 5.2。
- **`daily-pnl` 端点可能较慢/有 `gaps`** → 概览块把它降级为「不完整」标记（沿用 `daily-pnl-tracking`
  的 `gaps` 语义），而不是当成 0。

## Migration Plan

1. 适配器 + 注册 + 卡片映射 → `node --test scripts/test-paper-trading-board.mjs`。
2. `openspec` 校验 → 出片（公开仓 CI → hkccr → ccr → 滚 tag）。
3. 真账号验收：连接凭据后打开 `/boards/paper-trading`，四块有真实数据、无模型回合。
4. 回滚：删 `BOARD_CREDENTIAL` 那一项即回到「没有这块板」（`hasBoard` 为 false，卡片不给按钮）。

## Open Questions

- `/api/v1/accounts/{id}/summary` 与 `/daily-pnl` 的确切路径以服务路由为准（`routes/accounts.py`），
  task 1.1 会先列一遍真实端点再落常量；不改变本设计的分块结构。
