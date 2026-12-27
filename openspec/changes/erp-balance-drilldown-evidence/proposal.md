---
stories:
  - us-erp-balance-drilldown
---

# erp 故事证据：余额能下钻到组成它的每一笔分录

## Stories

- us-erp-balance-drilldown

## Why

erp 蓝图里 `us-erp-balance-drilldown`（acc-erp-10 / acc-erp-11）仍是 draft、没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

账本内核本体不在本仓（产品在 erp.finddatatech.cloud / fd-erp-ledger-mcp，本仓只登记领域与目录入口），本仓已登记的真实锚：

- `web/public/domains.json` erp `dossier.example_exchange`（2026-11-30）：`acme 租户：1300 借 50 / 贷 50 / 余额 0（2 笔），4000 同`；`demo.expected.zh`（2026-11-29 query_balance 实测回执）`balances[1300].entries=2`；
- `web/public/domains.json` erp `dossier.how_it_works` 第三条「余额由分录重算，对账滩头只读对齐三方」；
- `market-annotations.json` fd-erp-ledger-mcp 工具契约：`query_entries`（READ，分页读取已入账分录 posted journal lines，带 `rows_returned` 戳）、`query_balance`（余额由 `journal_entries` 确定性重算、不设独立余额字段）、`query_object_balance`（重算校验只验读、不是读路径）；
- `lib/wire-tool-risk.js`：`query_entries=read`、`query_balance=read`（下钻只读）。

但仓内没有把「从科目余额下钻到逐笔分录（日期/摘要/借贷/金额）且逐笔求和 = 余额」和「快照与分录重算不一致时以重算为准并报差异」变成可跑判据的对象。本次补齐最小可执行口径器、诚实标注来源的演示 fixture 与证据声明，不改外部产品仓。

## What Changes

1. 新增 `lib/erp-balance-drilldown.js`：
   - `drilldownAccountEntries(ledger, accountCode, options)`：按科目下钻到逐笔分录（日期/摘要/借贷/金额），笔数按分录去重计数，逐笔借贷合计即科目余额，分页带 `rowsReturned` / `totalRows` / `hasMore` 戳；同科目多币种不指定币种 fail-closed，分录形状非法/不平衡/重复 id fail-closed；
   - `recomputeBalance(ledger, accountCode, snapshotRow)`：以分录重算为准（`authoritative="entries"`），逐字段（debit/credit/balance/entries）报快照差异；返回的 `balance` 永远是重算值，快照原值只留在 `snapshot`——不以快照余额冒充；
   - `recomputeSnapshot(ledger, snapshotPayload)`：对 `query_balance` 形状的整张余额快照重算，`balances` 为分录重算权威读数，逐科目报差异；跨租户快照拒绝。
2. 新增 `test/fixtures/erp/acme-balance-drilldown.json`：按 acme 余额回执读数（1300 借 50 / 贷 50 / 余额 0，2 笔）与跨境科目（X-0006 平台在途回款 → 1300）构造的 2 笔演示分录（含 matching / stale 两份余额快照）；fixture 显式标注「不是 query_entries 线上实测回执」，不伪造线上证据。
3. 新增 `test/erp-balance-drilldown.test.mjs`：12 条单测覆盖下钻逐笔/分页/多币种/非法形状 fail-closed、重算一致/不一致/整张快照重算与差异字段、跨租户拒绝。
4. 扩展 `scripts/test-erp-stories.mjs`：新增 `us-erp-balance-drilldown.acc-erp-10` / `.acc-erp-11` 两条场景判据。
5. `acceptance.yaml`：以 `command-succeeds` 声明 2 条场景；`product-blueprints/erp.yaml` 为 `us-erp-balance-drilldown` 登记 `links.changes: [erp-balance-drilldown-evidence]` 并追加 history v6（version 5→6，status 保持 draft，不手改 verified）。

## 判据口径

- `acc-erp-10`：`example_exchange`（as_of 2026-11-30）回执自带「1300 借 50 / 贷 50 / 余额 0（2 笔）」且与 2026-11-29 query_balance 回执 `entries=2` 一致；`query_entries` 契约 READ/分页已入账分录/`rows_returned` 与工具面 `read` 在册；对 1300 下钻返回逐笔 2 笔（日期/摘要/借贷/金额），逐笔借方求和 50.00、贷方求和 50.00、借−贷 0.00 = 余额读数。
- `acc-erp-11`：`dossier.how_it_works`「余额由分录重算」+ `query_balance` 契约「由 journal_entries 确定性重算、不设独立余额字段」+ `query_object_balance` 重算校验锚在册；对 stale 快照 1300（借 50 / 贷 0 / 余额 50 / 1 笔）触发重算 → `authoritative="entries"`、判「不一致」、返回余额为分录重算 借 50 / 贷 50 / 余额 0 / 2 笔（不等于快照旧值 50），差异逐字段报 `credit`/`balance`/`entries`；整张快照重算同样以分录为准；matching 快照判一致。

## 非目标

- 不在本仓重实现 ERP 账本内核或伪造 `query_entries` 线上实测回执；`lib/erp-balance-drilldown.js` 只作故事判据口径器，不改外部产品、不写外部数据。
- 分录明细接口仍无线上实测回执，故事 status 保持 draft；不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。