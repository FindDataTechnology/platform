---
stories:
  - us-erp-three-way-match
---

# erp 故事证据：订单·收款·库存三方同口径对账 + 过账纪律按行业模板

## Stories

- us-erp-three-way-match

## Why

erp 蓝图里 `us-erp-three-way-match`（acc-erp-3 / acc-erp-4）已是 ready，但没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

账本内核与行业模板本体不在本仓（产品在 erp.finddatatech.cloud / fd-erp-ledger-mcp / fd-erp-vertical-templates，本仓只登记领域与目录入口），本仓已登记：

- `web/public/domains.json` erp：demo prompt「查一下演示租户的科目余额，并解释订单、收款、库存三方如何对上」、dossier.outcomes「订单·收款·库存三方按同一口径对账」、dossier.included.skills 含 `erp-posting-discipline`、boundaries「行业模板只覆盖跨境/餐饮/仓配」、solves[2] 三方只读对齐实测证据串；
- `market-catalog.json` fd-erp-ledger-mcp：复式事件账 + 只读对账滩头契约（借贷必平由数据库约束强制；写路径只出 proposal，确认门唯一落账；对账对外部系统零写入）；
- `lib/wire-tool-risk.js`：`run_reconciliation` / `get_recon_report` / `post_event` / `submit_posting_rule` / `approve_posting_rule` / `list_posting_rules` / `list_posting_gaps` 工具面风险快照；
- `test/fixtures/connector-bindings/crossborder-connector-pack.json`：recon 纪律技能（三方流逐笔对齐、四类差异双侧引用、对平台侧零写入）。

但仓内没有把「三方对照 + 差异清单 + 对平判定」和「三行业模板 × 四动作自动生产平衡分录」变成可跑判据的对象。本次补齐最小可执行口径器与证据声明，不改外部产品仓。

## What Changes

1. 新增 `lib/erp-three-way-match.js`：
   - `reconcileThreeWay(tenant)`：精确十进制（micro BigInt）算 订单金额 / 已收 / 库存变动价值 三方对照与逐条差异清单（missing_in_right / extra_in_right / amount_mismatch / status_mismatch，每条带原始单号引用）；差异为 0 明确 `verdict="对平"`，空数据报「无数据」不冒充对平，跨币种 fail-closed；
   - `postBusinessEvent(tenant, event)`：下单 / 收款 / 入库 / 出库任一动作自动生成借贷两行等额分录，科目取自租户所选行业模板（crossborder/restaurant/warehousing），未知模板/动作/金额 fail-closed 不猜科目。
2. 新增两份 fixture（均带仓外真实来源 provenance）：
   - `test/fixtures/erp/three-way-demo-tenants.json`：不平衡演示租户（记录号与金额同源 fd-erp 2026-11-07 跨境演示）与平衡对照租户；
   - `test/fixtures/erp/industry-account-mappings.json`：跨境/餐饮/仓配三套行业科目映射，原样取自 fd-erp-vertical-templates@20edf96 的 account-mapping packs。
3. 新增 `test/erp-three-way-match.test.mjs`：8 条单测覆盖三方对账、对平/无数据/状态不符/跨币种、模板映射对齐、12 笔自动分录与 fail-closed 负例。
4. 扩展 `scripts/test-erp-stories.mjs`：新增 `us-erp-three-way-match.acc-erp-3` / `.acc-erp-4` 两条场景判据。
5. `acceptance.yaml`：以 `command-succeeds` 声明 2 条场景；`product-blueprints/erp.yaml` 为 `us-erp-three-way-match` 登记 `links.changes: [erp-three-way-match-evidence]` 并追加 history v5（version 4→5，status 保持 ready，不手改 verified）。

## 判据口径

- `acc-erp-3`：demo prompt/outcomes/how_it_works/solves[2] 与 market-catalog 只读对账契约在册；对不平衡演示租户跑 `reconcileThreeWay` 得订单 490.00 / 已收 840.00 / 库存变动价值 430.00、差异 5 条（缺失/多余/金额不符，逐条带原始单号，结论「有差异」）；对平衡租户得 350.00/350.00/350.00、差异 0、结论明确「对平」。
- `acc-erp-4`：`dossier.included.skills` 含 `erp-posting-discipline`、boundaries 覆盖跨境/餐饮/仓配；三模板科目映射与真实 mapping fixture 逐项一致；三模板 × 四动作 = 12 笔自动生成分录借贷平衡（88.88/88.88）且科目随模板不同（下单贷方 X-0001/R-0001/SC-0001）；未知模板/未知动作 fail-closed。

## 非目标

- 不在本仓重实现 ERP 账本内核或外部模板仓；`lib/erp-three-way-match.js` 只作故事判据口径器，不改外部产品、不写外部数据。
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。