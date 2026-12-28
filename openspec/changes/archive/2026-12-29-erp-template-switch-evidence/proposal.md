---
stories:
  - us-erp-template-switch
---

# erp 故事证据：行业模板切换后科目与规则成套生效

## Stories

- `us-erp-template-switch` — 行业模板切换后科目与规则成套生效（r-operator / r-finance）。

## Why

erp 蓝图里 `us-erp-template-switch`（acc-erp-ts-1 / acc-erp-ts-2）此前没有判据口径器、没有场景探针，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描持续把它列为无载体故事。本 change 补齐行业模板成套切换的最小可交付闭环与可复跑证据：

- 新增 `lib/erp-template-switch.js`：`switchTenantTemplate` 把已按行业模板初始化的存量租户从旧模板一字成套切到新模板（科目表 `chartOfAccounts`、科目映射 `accountMapping`、过账规则 `postingRules` 一次性整体替换）；旧模板专有科目二选一明确取「保留余额」（`retain_balances`）——科目与切换时余额快照随切换退役（`status=retired`），不迁移、不改写历史分录、不再新增过账；`postSwitchEntry` 按切换后模板过账，拒绝发生日早于切换日的事件（`EVENT_BEFORE_SWITCH`）与命中退役科目的过账；`queryTenantBalances` 按已入账分录确定性重算科目余额，不设独立余额字段。
- 新增 `test/fixtures/erp/template-switch.json` 与 `test/erp-template-switch.test.mjs`：演示租户 `acme` 跨境模板 3 笔历史分录 → 2026-12-28 切换餐饮模板 → 切换后 2 笔按餐饮模板过账的完整判据样本，并如实标注为仓内口径器样本、非线上模板切换实测回执。
- 在 `scripts/test-erp-stories.mjs` 增加 `us-erp-template-switch.acc-erp-ts-1` / `.acc-erp-ts-2` 两条场景判据。
- 在 `acceptance.yaml` 声明两条 dotted 场景，并在蓝图 `links.changes` 双侧登记；故事 `status` 保持 `draft`。

## What Changes

1. 新增 `lib/erp-template-switch.js`：模板展开与校验、存量租户模板成套切换、旧模板专有科目「保留余额」处置、切换后过账与按分录重算余额口径器。
2. 新增 `test/fixtures/erp/template-switch.json`：演示租户 acme 跨境模板历史分录、切换回执样本、旧模板专有科目处置与切换后过账预期（如实标注非线上实测回执）。
3. 新增 `test/erp-template-switch.test.mjs`：覆盖两条验收场景、回执确定性、fail-closed 负例、多次切换与模板同源核对。
4. `scripts/test-erp-stories.mjs`：新增 `us-erp-template-switch.acc-erp-ts-1` / `.acc-erp-ts-2` 判据。
5. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，target 指向 `node scripts/test-erp-stories.mjs --story us-erp-template-switch --scenario <id>`。
6. 新增 `specs/erp-template-switch-evidence/spec.md` 与 `tasks.yaml`。
7. `product-blueprints/erp.yaml`：为 `us-erp-template-switch` 登记 `links.changes: [erp-template-switch-evidence]`，version 10→11 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- `acc-erp-ts-1`（演示租户当前为跨境模板 → 切换到餐饮模板 → 科目表与过账规则成套变化，旧模板专有科目被明确处置）：`scripts/test-erp-stories.mjs --story us-erp-template-switch --scenario acc-erp-ts-1` 锚定 `web/public/domains.json` erp `dossier.outcomes` 第二条与 `dossier.boundaries` 第三条（「行业模板只覆盖跨境/餐饮/仓配」），以及 `test/fixtures/erp/industry-account-mappings.json` 同源的三套行业模板。演示租户 `acme` 初始为跨境模板 `crossborder@1.1.2`（科目表 `X-0001..X-0008`，3 笔跨境历史分录）→ 2026-12-28 切到餐饮模板 `restaurant@1.0.0`：科目表整体换成 `R-0001..R-0007/K-1401`（旧模板 8 个专有科目零残留）、科目映射逐项指向内核通用科目最小集 v1、过账规则 4 动作逐项等于餐饮模板且不引用旧科目；旧模板专有科目按「保留余额」明确处置（`disposition=retain_balances`、`status=retired`、`balanceSnapshotAtSwitch` 等于切前余额读数，不迁移、不改写历史分录、不再新增过账），切换回执带日期与确定性摘要；同模板/未知模板/缺处置 fail-closed 且 store 逐字节不变。fixture 如实标注为仓内口径器样本、非线上实测回执、story 保持 draft。
- `acc-erp-ts-2`（切换前已有历史分录 → 切换后回查历史科目余额 → 历史分录不被改写；新模板只影响切换后的过账）：`scripts/test-erp-stories.mjs --story us-erp-template-switch --scenario acc-erp-ts-2` 锚定 `dossier.how_it_works` 第三条（「余额由分录重算」）、`market-catalog.json` fd-erp-ledger-mcp「已落账分录 append-only」、`market-annotations.json` 的 `approve_posting_rule`（「version changes never rewrite past entries」）/ `confirm_proposal`（append-only）/ `query_balance`（余额由 `journal_entries` 确定性重算）契约。切换前 3 笔跨境历史分录切后逐字节不变，回查历史科目余额逐字段与切前一致（X-0001 余 -120.00、X-0005 余 70.00、X-0006 余 50.00、X-0007 余 80.00、X-0008 余 -80.00）；切换后 2 笔事件按餐饮模板过账（order.placed 66.00 → R-0006/R-0001、inventory.outbound 20.00 → R-0002/K-1401），落账科目全部在当前科目表内、不命中退役旧科目，历史科目余额不变、新科目余额按预期、全账借 336.00 = 贷 336.00 自洽；发生日早于切换日的事件按新模板过账被拒 `EVENT_BEFORE_SWITCH` 且账本不变。

## 非目标

- 不在本仓重实现 ERP 账本内核或伪造线上 `fd-erp-vertical-api` / `fd-erp-ledger-mcp` 的模板切换实测回执；「保留余额」处置在仓内口径器中的语义由 `retiredAccounts` 退役记录 + 切换时余额快照 + 历史分录不改写承载，故事 `status` 保持 `draft`。
- 不迁移旧模板专有科目余额（二选一明确取「保留余额」；迁移未实现，`disposition` 传 `migrate` 等值 fail-closed）。
- 不改 `product-blueprints/erp.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；不在本包内归档本 change。

## Impact

- 代码：`lib/erp-template-switch.js`、`test/erp-template-switch.test.mjs`、`test/fixtures/erp/template-switch.json`、`scripts/test-erp-stories.mjs`。
- 文档/规格：`openspec/changes/erp-template-switch-evidence/*`、`product-blueprints/erp.yaml`（links + version 11 / history）。
- 验证：`node --test test/erp-template-switch.test.mjs`、两条 `scripts/test-erp-stories.mjs` 场景判据、`node scripts/check-story-acceptance-decl.mjs erp-template-switch-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`。