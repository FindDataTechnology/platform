# erp-credit-exposure-evidence Specification

## Purpose

锁定 erp 蓝图 `us-erp-credit-exposure` 故事的两条验收场景判据与证据口径：额度读数（额度 100,000 / AR 0 / 占用 7.50 / 可用 99,992.50）满足可用 = 额度 − AR − 占用 的自洽重算（acc-erp-8）；AR + 占用 + 新单超过额度时以 `CREDIT_EXCEEDED` 明确拒绝并给出缺口额、不静默放行（acc-erp-9），作为 `erp-credit-exposure-evidence` 的声明与执行证据。

## ADDED Requirements

### Requirement: erp 故事 us-erp-credit-exposure 以额度读数与真实超额度拒绝回执为证据源

erp 蓝图的 `us-erp-credit-exposure` SHALL 以 `web/public/domains.json` 的 2026-11-30 额度读数（`dossier.example_exchange`）与 2026-11-29 `query_balance` 回执 `credit` 块（limit 100000 / ar_balance 0 / reserved 7.50 / available 99992.50）、`market-annotations.json` 的信用工具契约、`lib/wire-tool-risk.js` 工具面快照、`lib/erp-credit-exposure.js` 口径器与 `receipts/acme-credit-exceeded-2026-12-28.json`（本地真跑 fd-erp-ledger-mcp 真实代码 + 真实 PostgreSQL 临时库、如实标注非生产回执）为证据源；判据 MUST 可执行，缺字段或契约漂移时 MUST 具名报红。

#### Scenario: 额度口径一次返回且可用 = 额度 − AR − 占用 自洽

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-credit-exposure --scenario acc-erp-8`
- **THEN** 退出 0：`example_exchange`（as_of 2026-11-30）agent 回执含「额度 100,000 / AR 0 / 占用 7.50 / 可用 99,992.50」；query_balance 回执 `credit` 块同值；`evaluateCreditPosition` 判自洽（额度 100,000.00 − AR 0.00 − 占用 7.50 = 可用 99,992.50），篡改可用 0.01 的负例判不自洽；`query_credit=read`（AR 由分录重算）、`reserve_credit=write`（CREDIT_EXCEEDED + breakdown、不写复式分录）等契约与工具面在册

#### Scenario: 超额度新单明确报超额度并给出缺口额，不静默放行

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-credit-exposure --scenario acc-erp-9`
- **THEN** 退出 0：冻结的 2026-12-28 本地真跑拒绝回执记录起点额度位（额度 100,000 / AR 0 / 占用 7.50 / 可用 99,992.50）与新单 99,993.00（AR + 占用 + 新单 = 100,000.50 > 额度 100,000）；回执 error.code=`CREDIT_EXCEEDED` 且消息明确报额度不足并带请求金额，detail 含 limit/ar_balance/reserved/requested/available，缺口 0.50 = requested − available；`checkCreditOrder` 判 reject 且消息写「超额度」与「缺口 0.50」；被拒请求未新增占用行（1→1）、可用保持 99,992.50、分录表不变；额度边界 99,992.50 放行且剩余 0.00

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-credit-exposure-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/erp.yaml` 的 `us-erp-credit-exposure` 的 `links.changes` 含 `erp-credit-exposure-evidence`，且 status 仍为 draft