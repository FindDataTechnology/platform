---
stories:
  - us-sec-account-summary
---

# securities-trading 账户摘要故事证据：登录即看到账户摘要、持仓与最近成交

## Stories

- us-sec-account-summary

## Why

`us-sec-account-summary`（打开模拟盘看到账户现金、权益、持仓与最近成交，字段齐全能直接消费）已是 ready，但没有挂任何 change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

仓内已有对应实现载体与真实回执：

- `web/public/domains.json` securities-trading 条目带 `demo.sample`（paper.finddatatech.cloud · pt-trial，2026-11-30 真实回执）：`account{currency USD, cash_balance 69884.1600, equity 100000.0000, open_positions 1}`、`positions[{symbol 007355, quantity 7904, avg_price 3.81020243}]`、`last_fill{symbol 007355, side BUY, quantity 7894, price 3.81000000, ts 2026-10-26T07:04:06Z}`；`status.kind=available` / `last_verified=2026-11-30`；`access=public` / `evidence.public_ok=true`；`demo.channel_evidence.product` 记 200 与「真实返回」。
- `lib/board-adapters.js` 的 `PaperTradingBoardAdapter` 登录后用用户自己的 `fdt_` 令牌真读 `/api/v1/accounts/{id}`、`/positions`、`/fills` 等端点，把 overview 归一为 `currency`/`cash_balance`/`equity`/`open_positions`、positions 保留 `symbol`/`quantity`/`avg_price`、fills 归一为 `symbol`/`side`/`quantity`/`price`/`ts` 并附 `last_fill`；`server/board-mcp.js` 透传 `last_fill`。
- `web/src/components/domain/DomainSolutionView.tsx` 无登录门直接渲染 `demo.sample.body`（公开面与登录路径同一组字段）。

缺的是把这些判据写成可复跑的探针并走完 Tide 证据链：`links.changes` 未登记本 change，`openspec/changes/` 下没有载体 change 与 `acceptance.yaml` 场景声明。

## What Changes

1. `scripts/test-securities-trading-stories.mjs`：2 条场景判据（真实回执结构断言 + 看板适配器真读账户/持仓/成交端点并核对字段 + 公开面同字段断言，非静态 grep）。
2. `acceptance.yaml`：2 条 dotted 场景声明（`us-sec-account-summary.acc-sec-1` / `us-sec-account-summary.acc-sec-2`）。
3. 蓝图 `product-blueprints/securities-trading.yaml` 的 ready 故事 `us-sec-account-summary` 双侧登记（`links.changes` 挂本 change，版本 3→4；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-sec-1`：读取 domains.json 的 securities-trading 条目：`status.kind=available`、`last_verified=2026-11-30`、`demo.sample.kind=json` 且标题含「真实返回」，`as_of=2026-11-30`、来源指向 paper.finddatatech.cloud；解析回执 body 并对 `account`（USD / 69884.1600 / 100000.0000 / open_positions 1）、`positions[0]`（007355 / 7904 / 3.81020243）、`last_fill`（007355 BUY 7894 @ 3.81000000，ts 2026-10-26T07:04:06Z）逐字段断言。随后用同一份真实回执构造上游响应，驱动 `PaperTradingBoardAdapter.fetchBlocks`：登录路径必须真读 `/api/v1/accounts/pt-trial`、`/positions`、`/fills` 等端点且每个请求携带用户自己的 Bearer `fdt_` 令牌、输出不含令牌；overview 返回 currency/cash_balance/equity/open_positions，positions 返回 symbol/quantity/avg_price，fills 块返回归一后的成交列表与 `last_fill`。
- `acc-sec-2`：`access=public`、`evidence.public_ok=true`、`demo.kind=web`、`demo.channels` 含 product、`demo.channel_evidence.product`（verified_at=2026-11-30）记 200 与「真实返回」；匿名可见 `demo.sample` 与登录路径字段集一致（account 四键、position 三键、last_fill 五键，不额外承诺）；`DomainSolutionView` 无登录门直接渲染 `demo.sample`；`web/public/domains.json` 与 `facet/web/public/domains.json` 的条目同源，公开截图存在。

## 证据边界

模拟盘产品本体在 paper.finddatatech.cloud（本仓不做登录与实盘撮合），本仓判据落在 domains.json 的真实回执、看板适配器的真实端点读取归一逻辑（用真实回执构造上游夹具）与公开面同字段断言；不伪造新的线上调用结果，不改动 product-blueprints 的故事状态为 verified（由 Tide gate/verdict 按证据判定）。

## 待办

- [x] 探针 2 场景真实锚（`node scripts/test-securities-trading-stories.mjs --all`）
- [x] 蓝图双侧登记（links.changes 挂本 change，status 保持 ready）