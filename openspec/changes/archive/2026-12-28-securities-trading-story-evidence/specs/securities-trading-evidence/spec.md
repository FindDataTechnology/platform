# securities-trading-evidence Specification

## Purpose

锁定 `us-sec-account-summary`（登录即看到账户摘要、持仓与最近成交）故事的可执行证据口径：以 `web/public/domains.json` 的 2026-11-30 真实回执（`demo.sample`）、`PaperTradingBoardAdapter` 对账户/持仓/成交端点的真读与字段归一、`DomainSolutionView` 公开面渲染以及声明与蓝图双侧登记为判据对象，由 Tide gate/verdict 按证据判定故事状态。

## ADDED Requirements

### Requirement: 账户摘要故事的验收以真实回执、看板适配器真读与公开面同字段为证据源

securities-trading 蓝图的 `us-sec-account-summary` SHALL 以 `web/public/domains.json` 的 securities-trading 条目（`demo.sample` 真实回执、`status`、`evidence.public_ok`、`demo.channel_evidence.product`）、`lib/board-adapters.js` 的 `PaperTradingBoardAdapter` 端点读取与字段归一、`server/board-mcp.js` 的 `last_fill` 透传以及 `web/src/components/domain/DomainSolutionView.tsx` 的公开面渲染为验收对象；判据 MUST 是可执行断言，字段缺失或漂移时 MUST 具名报红。

#### Scenario: 登录路径返回机读账户/持仓/成交字段

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-account-summary --scenario acc-sec-1`
- **THEN** 退出 0：domains.json 回执 `account{currency USD, cash_balance 69884.1600, equity 100000.0000, open_positions 1}`、`positions[{symbol 007355, quantity 7904, avg_price 3.81020243}]`、`last_fill{symbol 007355, side BUY, quantity 7894, price 3.81000000, ts 2026-10-26T07:04:06Z}` 逐字段一致；`PaperTradingBoardAdapter` 真读 `/api/v1/accounts/pt-trial`、`/positions`、`/fills` 且每请求携带用户 Bearer 令牌、输出不泄露令牌；overview/positions/fills 块返回同名字段与 `last_fill`

#### Scenario: 公开面与登录路径同字段，不额外承诺

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-account-summary --scenario acc-sec-2`
- **THEN** 退出 0：`access=public`、`evidence.public_ok=true`、`demo.channel_evidence.product` 记 200 与「真实返回」；匿名 `demo.sample` 的 account/position/last_fill 键集与登录路径一致；`DomainSolutionView` 无登录门渲染 demo.sample；web 与 facet 两份公开目录条目同源

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-trading-story-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/securities-trading.yaml` 的 `us-sec-account-summary` 的 `links.changes` 含 `securities-trading-story-evidence`，且 status 仍为 ready