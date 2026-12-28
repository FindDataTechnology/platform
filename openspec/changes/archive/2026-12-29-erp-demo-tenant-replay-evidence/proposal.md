---
stories:
  - us-erp-demo-tenant-replay
---

# erp 故事证据：演示租户从空账本重放初始化，结果每次一致

## Stories

- us-erp-demo-tenant-replay

## Why

erp 蓝图里 `us-erp-demo-tenant-replay`（acc-erp-rp-1 / acc-erp-rp-2）仍是 draft、没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

账本内核本体不在本仓（产品在 erp.finddatatech.cloud / fd-erp-ledger-mcp，本仓只登记领域与目录入口），本仓已登记的真实锚：

- `web/public/domains.json` erp：演示租户 `acme` 的 2026-11-29 `query_balance` 实测回执（1300/4000 借 50.00 / 贷 50.00 / 余额 0.00，各 2 笔）、`dossier.quickstart` 演示租户 prompt；
- `market-annotations.json` fd-erp-ledger-mcp.query_balance：余额由 `journal_entries` 确定性重算、不设独立余额字段（重置重放后余额读数同口径重算）；
- `lib/wire-tool-risk.js`：`query_balance=read`。

但仓内没有把「重置只作用于演示租户」与「从空账本重放初始化脚本后余额回到初始值、重放两次逐项一致」变成可跑判据的对象。本次补齐最小可执行口径器、如实标注来源的演示 fixture 与证据声明，不改外部产品仓。

## What Changes

1. 新增 `lib/erp-demo-tenant-replay.js`：
   - `resetAndReplayDemoTenant(store, tenant, { initScript, demoTenants })`：只允许演示租户（缺省 `acme`，slug 形状 + 白名单 fail-closed）；先校验 store / 租户白名单 / 初始化脚本（形状、借贷平衡、重复分录 id、混合币种、正金额），全部通过后原子提交——清空该演示租户现有流水并按初始化脚本（规范化排序）重放；输出 `query_balance` 形状的逐科目余额读数与确定性 `digest`；非演示租户抛 `NON_DEMO_TENANT`，store 内任何租户账本都不被修改；
   - `computeBalances(entries)`：按已入账分录确定性重算科目余额（debit/credit/balance/entries，按科目代码排序）；
   - `isDemoTenant(tenant, demoTenants)`：演示租户白名单判定。
2. 新增 `test/fixtures/erp/demo-tenant-replay.json`：演示租户 `acme` 的初始化脚本（`quickstart-demo-init/v1`，2 笔分录重放出 2026-11-29 回执的 1300/4000 借 50 / 贷 50 / 余额 0（各 2 笔））、预置 4 笔上游流水（余额已偏离初始值）、真实租户 `northwind` 账本与预期初始余额；fixture 显式标注「不是线上重置接口/初始化脚本的实测回执」，不伪造线上证据。
3. 新增 `test/erp-demo-tenant-replay.test.mjs`：12 条单测覆盖重置回初始值、重放两次逐项一致（含间隔期新增流水）、输入序无关的确定性、脚本不被修改、非演示/未知租户拒绝且账本无变化、初始化脚本与 store 非法形状 fail-closed、空账本重放。
4. 扩展 `scripts/test-erp-stories.mjs`：新增 `us-erp-demo-tenant-replay.acc-erp-rp-1` / `.acc-erp-rp-2` 两条场景判据，并锚定 `domains.json` 2026-11-29 实测回执与 quickstart 演示租户 prompt。
5. `acceptance.yaml`：以 `command-succeeds` 声明 2 条场景；`product-blueprints/erp.yaml` 为 `us-erp-demo-tenant-replay` 登记 `links.changes: [erp-demo-tenant-replay-evidence]` 并追加 history v8（version 7→8，status 保持 draft，不手改 verified）。

## 判据口径

- `acc-erp-rp-1`：演示租户 `acme` 预置 4 笔上游流水后余额偏离初始值；重置并从空账本重放 `quickstart-demo-init/v1`（2 笔分录）后丢弃全部 4 笔流水，余额回到初始值 1300/4000 借 50.00 / 贷 50.00 / 余额 0.00（各 2 笔），且与 `domains.json` 2026-11-29 `query_balance` 实测回执逐项一致；间隔期再增 1 笔流水后二次重放，余额读数逐行、落账分录与 digest 与首次完全一致。
- `acc-erp-rp-2`：非演示租户 `northwind`（以及未知租户）发起同样的重置被拒（`NON_DEMO_TENANT`，重置只作用于演示租户 `acme`）；拒绝后整个 store 逐字节不变，真实租户账本分录与科目余额均无变化。

## 非目标

- 不在本仓重实现 ERP 账本内核或伪造线上重置接口回执；`lib/erp-demo-tenant-replay.js` 只作故事判据口径器，不改外部产品、不写外部数据。
- 重置接口/初始化脚本仍无线上实测回执，故事 status 保持 draft；不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。