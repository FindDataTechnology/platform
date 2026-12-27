# erp-ledger-evidence Specification

## Purpose

锁定 `us-erp-ledger-balance`（演示租户的科目余额可查，借贷自洽）故事的可执行证据口径：以 `web/public/domains.json` 的 fd-erp-ledger-mcp 2026-11-29 `query_balance` acme 实测回执、`market-catalog.json` 的复式账本内核契约与 `lib/wire-tool-risk.js` 工具面风险快照为证据对象，复跑 `acc-erp-1` / `acc-erp-2` 两条场景判据（余额回执可判；借贷自洽与不平衡负例可判）并校验声明与蓝图双侧登记，由 Tide gate/verdict 按证据判定故事状态。

## Requirements

### Requirement: erp 的 ready 故事 us-erp-ledger-balance 以真实实测回执与内核契约为证据源

erp 蓝图的 `us-erp-ledger-balance` SHALL 以 `web/public/domains.json` 的 fd-erp-ledger-mcp 2026-11-29 实测 `query_balance` 回执、`market-catalog.json` 的内核合约与 `lib/wire-tool-risk.js` 工具面快照为证据对象；判据 MUST 可执行，字段缺失或契约漂移时 MUST 具名报红。

#### Scenario: query_balance 余额回执可判

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-ledger-balance --scenario acc-erp-1`
- **THEN** 退出 0，acme 回执中 1300/4000 借/贷 50.00/50.00 余额 0.00、memo.invest_decision 借贷同值余额 0.00（各 2 笔），gateway_mcp face 与 market-catalog 登记 URL 一致

#### Scenario: 借贷自洽与不平衡负例可判

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-ledger-balance --scenario acc-erp-2`
- **THEN** 退出 0，全部科目借方合计 = 贷方合计且逐科目 余额=借−贷；不平衡分录（借 100.00 / 贷 90.00）被复式恒等式判不平衡；内核契约「借贷必平由数据库约束强制 / 写路径只出 proposal，确认门唯一落账」与工具面快照在册

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-story-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/erp.yaml` 的 `us-erp-ledger-balance` 的 `links.changes` 含 `erp-story-evidence`，且 status 仍为 ready
