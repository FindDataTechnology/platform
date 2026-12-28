# erp-template-switch-evidence Specification

## Purpose

erp 蓝图 `us-erp-template-switch`（行业模板切换后科目与规则成套生效）的验收证据契约：以 `web/public/domains.json` erp `dossier.outcomes` 第二条、`dossier.boundaries` 第三条、`dossier.how_it_works` 第三条，`market-catalog.json` / `market-annotations.json` 的 fd-erp-ledger-mcp 契约（已落账分录 append-only、版本变更不改写历史分录、余额由分录确定性重算），以及如实标注非线上实测回执的 `test/fixtures/erp/template-switch.json` 为证据源，经 `scripts/test-erp-stories.mjs` 的 `us-erp-template-switch.acc-erp-ts-1` / `.acc-erp-ts-2` 两条判据复跑；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 切换到新行业模板时科目表、映射与过账规则成套变化且旧专有科目明确处置
`us-erp-template-switch` SHALL 以 `lib/erp-template-switch.js`（`switchTenantTemplate`）与 `scripts/test-erp-stories.mjs` 的 `us-erp-template-switch.acc-erp-ts-1` 判据为证据：切换 MUST 成套替换科目表、科目映射与过账规则；旧模板专有科目 MUST 按「保留余额」明确处置（退役 + 余额快照，不迁移、不改写历史分录、不再新增过账）；失败 MUST fail-closed 且 store 不变。

#### Scenario: 跨境模板租户切换到餐饮模板，科目表/映射/过账规则成套替换且旧专有科目按保留余额处置
- **GIVEN** 演示租户 `acme` 已按跨境模板 `crossborder@1.1.2` 初始化（科目表 `X-0001..X-0008`，3 笔跨境历史分录）与 `test/fixtures/erp/template-switch.json` 的切换样本（`switched_at=2026-12-28`、`disposition=retain_balances`）
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-template-switch --scenario acc-erp-ts-1`
- **THEN** 退出 0 并输出 `pass us-erp-template-switch.acc-erp-ts-1`：科目表 `X-0001..X-0008` → `R-0001..R-0007/K-1401`（旧模板 8 个专有科目全部退出），映射 8 条逐项等于餐饮模板、过账规则 4 动作整体替换（order.placed R-0006/R-0001 等，不引用旧科目）；旧模板专有科目 8 个 `disposition=retain_balances`、`status=retired`、余额快照等于切前读数（X-0005 借 120.00 / 贷 50.00 / 余 70.00 / 2 笔等）；切换回执带日期 2026-12-28 与 chartDigest/receiptDigest；同模板 `SAME_TEMPLATE`、未知模板 `UNKNOWN_TEMPLATE` 拒绝且 store 不变；fixture 如实标注为仓内口径器样本、非线上实测回执、story 保持 draft

### Requirement: 切换不改写历史分录且新模板只影响切换后的过账
`us-erp-template-switch` SHALL 以 `lib/erp-template-switch.js`（`postSwitchEntry` / `queryTenantBalances`）与 `scripts/test-erp-stories.mjs` 的 `us-erp-template-switch.acc-erp-ts-2` 判据为证据：切换 MUST NOT 改写历史分录，回查历史科目余额 MUST 与切前逐字段一致；新过账 MUST 按新模板追加且不命中退役旧科目；早于切换日的事件 MUST 被拒 `EVENT_BEFORE_SWITCH`。

#### Scenario: 切换后回查历史科目余额不变，切换后 2 笔事件按餐饮模板过账且旧科目余额不变
- **GIVEN** 演示租户 `acme` 切换前有 3 笔跨境历史分录（X-0001 余 -120.00、X-0005 余 70.00、X-0006 余 50.00、X-0007 余 80.00、X-0008 余 -80.00）、2 笔切换后事件（order.placed 66.00 于 2026-12-28、inventory.outbound 20.00 于 2026-12-29）与 1 笔早于切换日的负例事件（2026-12-27 order.placed 30.00）
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-template-switch --scenario acc-erp-ts-2`
- **THEN** 退出 0 并输出 `pass us-erp-template-switch.acc-erp-ts-2`：历史分录逐字节不变，切换后回查历史科目余额逐字段与切前一致；2 笔新事件按餐饮模板过账（`acme:order.placed:SW-NEW-0001` → R-0006/R-0001、`acme:inventory.outbound:SW-NEW-0002` → R-0002/K-1401），落账科目全在当前科目表内且不命中退役旧科目；切换后回查 5 笔分录余额与 fixture 预期一致、全账借 336.00 = 贷 336.00 自洽、旧科目余额不变；早于切换日事件被拒 `EVENT_BEFORE_SWITCH` 且账本不变；append-only / 版本变更不改写历史分录 / 余额由分录重算契约在册

### Requirement: us-erp-template-switch 场景声明与蓝图双侧登记
`erp-template-switch-evidence` SHALL 在 `acceptance.yaml` 声明 `us-erp-template-switch` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-erp-template-switch 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-template-switch-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-erp-template-switch.acc-erp-ts-1`、`us-erp-template-switch.acc-erp-ts-2`）valid；`product-blueprints/erp.yaml` 的 `us-erp-template-switch` 的 `links.changes` 含 `erp-template-switch-evidence`，且 `status` 仍为 draft