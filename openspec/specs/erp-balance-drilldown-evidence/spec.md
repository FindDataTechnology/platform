# erp-balance-drilldown-evidence Specification

## Purpose

锁定 `us-erp-balance-drilldown` 故事的两条可执行证据判据与双侧登记：1300 科目余额下钻到逐笔分录且逐笔借贷求和等于余额（acc-erp-10）；快照与分录重算不一致时以分录重算为准并逐字段报差异（acc-erp-11）。

## Requirements

### Requirement: erp 故事 us-erp-balance-drilldown 以余额回执、分录下钻与重算口径为证据源

erp 蓝图的 `us-erp-balance-drilldown` SHALL 以 `web/public/domains.json` 的 2026-11-30 余额读数（1300 借 50 / 贷 50 / 余额 0（2 笔））、`dossier.how_it_works`「余额由分录重算」、`market-annotations.json` 的 `query_entries` / `query_balance` / `query_object_balance` 契约、`lib/wire-tool-risk.js` 工具面快照以及 `test/fixtures/erp/acme-balance-drilldown.json`（如实标注非线上实测回执的演示分录）为证据对象；判据 MUST 可执行，字段缺失或契约漂移时 MUST 具名报红。

#### Scenario: 1300 余额下钻到逐笔分录且逐笔求和等于余额

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-balance-drilldown --scenario acc-erp-10`
- **THEN** 退出 0：`example_exchange`（as_of 2026-11-30）自带「1300 借 50 / 贷 50 / 余额 0（2 笔）」且 query_balance 回执 `entries=2`；`query_entries` 契约为 READ/分页已入账分录/`rows_returned` 且工具面为 read；对 1300 下钻返回逐笔 2 笔（日期/摘要/借贷/金额），逐笔借方求和 50.00、贷方求和 50.00、借−贷 0.00 = 科目余额

#### Scenario: 快照与分录重算不一致时以重算为准并报差异

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-balance-drilldown --scenario acc-erp-11`
- **THEN** 退出 0：`dossier.how_it_works` 含「余额由分录重算」、`query_balance` 契约声明由 `journal_entries` 确定性重算且不设独立余额字段、`query_object_balance` 声明重算校验只验读；stale 快照 1300（借 50 / 贷 0 / 余额 50 / 1 笔）触发重算后 `authoritative="entries"`、判「不一致」、返回余额为分录重算 借 50 / 贷 50 / 余额 0 / 2 笔且不等于快照旧值，差异字段含 `credit`/`balance`/`entries`；整张快照重算同样以分录为准；matching 快照判一致

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-balance-drilldown-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/erp.yaml` 的 `us-erp-balance-drilldown` 的 `links.changes` 含 `erp-balance-drilldown-evidence`，且 status 仍为 draft
