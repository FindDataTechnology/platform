# erp-demo-tenant-replay-evidence Specification

## Purpose

锁定 erp 蓝图 `us-erp-demo-tenant-replay`（演示租户从空账本重放初始化）两条验收场景的证据口径与可复跑边界：演示租户 `acme` 重置并从空账本重放初始化脚本后余额回到 2026-11-29 `query_balance` 实测回执的初始值且两次重放逐项一致；非演示租户发起同样重置被拒且真实租户账本无变化。证据以判据口径器 `lib/erp-demo-tenant-replay.js`、如实标注非线上回执的 fixture 与 `scripts/test-erp-stories.mjs` 场景探针为准，不改外部产品仓。

## ADDED Requirements

### Requirement: erp 故事 us-erp-demo-tenant-replay 以演示租户重置重放口径与实测余额回执为证据源

erp 蓝图的 `us-erp-demo-tenant-replay` SHALL 以 `web/public/domains.json` 的演示租户 `acme` 2026-11-29 `query_balance` 实测回执（1300/4000 借 50.00 / 贷 50.00 / 余额 0.00，各 2 笔）、`dossier.quickstart` 演示租户 prompt、`market-annotations.json` 的 `query_balance` 契约（余额由 `journal_entries` 确定性重算、不设独立余额字段）以及 `test/fixtures/erp/demo-tenant-replay.json`（如实标注非线上重置接口实测回执的演示初始化脚本与流水）为证据对象；判据 MUST 可执行，字段缺失或契约漂移时 MUST 具名报红。

#### Scenario: 演示租户重置并重放初始化后余额回到初始值且重放两次逐项一致

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-demo-tenant-replay --scenario acc-erp-rp-1`
- **THEN** 退出 0：演示租户 `acme` 预置上游流水后余额偏离初始值；重置并从空账本重放 `quickstart-demo-init/v1` 丢弃全部上游流水、只保留 2 笔初始化分录，余额回到初始值 1300/4000 借 50.00 / 贷 50.00 / 余额 0.00（各 2 笔，与 2026-11-29 实测回执逐项一致）；间隔期再增流水后二次重放，余额读数逐行、落账分录与 digest 与首次完全一致

#### Scenario: 非演示租户发起同样重置被拒绝且真实租户账本无变化

- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-demo-tenant-replay --scenario acc-erp-rp-2`
- **THEN** 退出 0：非演示租户 `northwind`（及未知租户）发起重置被拒（`NON_DEMO_TENANT`，重置只作用于演示租户 `acme`）；拒绝后 store 逐字节不变，真实租户账本分录与科目余额无变化

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-demo-tenant-replay-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/erp.yaml` 的 `us-erp-demo-tenant-replay` 的 `links.changes` 含 `erp-demo-tenant-replay-evidence`，且 status 仍为 draft