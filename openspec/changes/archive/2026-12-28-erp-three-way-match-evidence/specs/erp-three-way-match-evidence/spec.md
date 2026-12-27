# erp-three-way-match-evidence Specification

## Purpose

为 `us-erp-three-way-match` 故事提供可执行契约：以 `reconcileThreeWay` 输出订单金额 / 已收 / 库存变动价值三方对照与逐条差异清单、零差异明确报「对平」，并以跨境/餐饮/仓配三套行业模板为下单/收款/入库/出库动作自动生成借贷平衡分录，作为 acc-erp-3 / acc-erp-4 的场景证据。

## ADDED Requirements

### Requirement: erp 的 ready 故事 us-erp-three-way-match 以三方对账查询与模板过账判据为证据源

erp 蓝图的 `us-erp-three-way-match` SHALL 以 `web/public/domains.json` 的 demo prompt / dossier / solves 证据、`market-catalog.json` 的只读对账与复式账本契约、`lib/wire-tool-risk.js` 工具面快照、跨境 recon 纪律技能、以及 `test/fixtures/erp/` 的演示租户与三套行业科目映射 fixture 为证据对象；判据 MUST 可执行，字段缺失或契约漂移时 MUST 具名报红。

#### Scenario: 三方对照与差异清单可判（含零差异对平）

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-three-way-match --scenario acc-erp-3`
- **THEN** 退出 0：不平衡演示租户输出订单金额 490.00 / 已收 840.00 / 库存变动价值 430.00、差异 5 条（缺失/多余/金额不符，逐条带原始单号）并判「有差异」；平衡租户输出 350.00/350.00/350.00、差异 0 并明确报「对平」

#### Scenario: 过账纪律与行业模板科目映射可判

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-three-way-match --scenario acc-erp-4`
- **THEN** 退出 0：`erp-posting-discipline` 在 dossier.included.skills 在册；跨境/餐饮/仓配三套模板科目映射与真实 mapping fixture 逐项一致；三模板 × 下单/收款/入库/出库四动作自动生成 12 笔借贷平衡分录且科目随所选模板（下单贷方 X-0001/R-0001/SC-0001）；未知模板/未知动作 fail-closed

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-three-way-match-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/erp.yaml` 的 `us-erp-three-way-match` 的 `links.changes` 含 `erp-three-way-match-evidence`，且 status 仍为 ready