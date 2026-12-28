---
stories:
  - us-erp-posting-gap-queue
---

# erp 故事证据：缺过账规则的事件挂「待补」，不硬过账

## Stories

- `us-erp-posting-gap-queue` — 缺过账规则的事件挂「待补」，不硬过账（r-operator / r-finance）。

## Why

erp 蓝图里 `us-erp-posting-gap-queue`（acc-erp-6 / acc-erp-7）的判据载体已在前序 sprint（sprint-20261229-000715 pkt-090，commit `a3523b464a`）落地：`lib/erp-posting-gap-queue.js`、`test/fixtures/erp/posting-gap-queue.json`、`test/erp-posting-gap-queue.test.mjs` 与 `scripts/test-erp-stories.mjs` 的 `us-erp-posting-gap-queue.acc-erp-6` / `.acc-erp-7` 两条场景判据均在仓内可复跑，但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为无载体故事（carrier gap）。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为（两条场景判据与 10 条单测均 pass），补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双向登记；不重复实现口径器、不改 `lib/erp-posting-gap-queue.js` 与既有探针，不把故事 `status` 手改成 verified（保持 draft）。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-erp-posting-gap-queue.acc-erp-6` 与 `us-erp-posting-gap-queue.acc-erp-7`，target 指向 `node scripts/test-erp-stories.mjs --story us-erp-posting-gap-queue --scenario <id>`，expect 为 `pass`。
2. 新增 `specs/erp-posting-gap-queue-evidence/spec.md`：补充 `us-erp-posting-gap-queue` 的证据口径规格增量（两条场景的判据 + 声明与蓝图双侧登记），并带实质 `## Purpose`。
3. `product-blueprints/erp.yaml`：为 `us-erp-posting-gap-queue` 登记 `links.changes: [erp-posting-gap-queue-evidence]`，version 9→10 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-erp-6`（一条事件没有匹配的过账规则 → 该事件进入账本事件流 → 事件出现在待补清单且不生成任何分录；待补条数等于未匹配事件数，不静默丢弃也不默认硬过账）：`scripts/test-erp-stories.mjs --story us-erp-posting-gap-queue --scenario acc-erp-6` 锚定 `web/public/domains.json` erp `dossier.how_it_works[0]`（「订单与外部事实进入事件流，缺过账规则就挂待补」）、`market-annotations.json` fd-erp-ledger-mcp 的 `list_posting_gaps`（待补过账清单：谁在等规则、等哪条规则）、`list_posting_rules`（draft/active/retired）、`submit_posting_rule`（草稿不参与过账，必须审批生效）、`post_event`（同一事件最多过账一次）契约与 `lib/wire-tool-risk.js` 风险面；`test/fixtures/erp/posting-gap-queue.json` 的 5 条事件进入演示租户 `acme` 跨境模板账本事件流 → 已匹配 active 规则 2 条（`order.placed` 120.00 / 66.80）经唯一落账门生成借贷平衡复式分录，缺过账规则 3 条（`EVT-ACME-0002` inventory.inbound 80.00、`EVT-ACME-0003` inventory.outbound 45.50、`EVT-ACME-0005` inventory.adjust 12.00）挂待补：待补清单 3 条（= 未匹配事件数）、逐条 `hasJournalEntry=false`、事件流 `status=pending_rule` 且 `entryId=null`、分录数只增加已匹配条数；草稿规则仅作候选（`rule-crossborder-inventory-outbound-draft`）、跨模板 active 规则不匹配跨境租户（inventory.inbound 仍挂待补）；仅未匹配事件进入事件流时账本分录逐字节不变、待补条数精确等于事件数。fixture 如实标注为仓内判据样本、非线上 fd-erp-ledger-mcp 实测回执、story 保持 draft。
- `acc-erp-7`（待补清单上的一条事件与一条候选过账规则 → 操作者确认该规则 → 事件按确认规则生成复式分录并离开待补清单；分录借贷相等由数据库约束强制）：`scripts/test-erp-stories.mjs --story us-erp-posting-gap-queue --scenario acc-erp-7` 锚定 `dossier.how_it_works[1]`（「规则确认后生成复式分录，借贷平衡由数据库约束」）、`market-catalog.json` fd-erp-ledger-mcp（「借贷必平由数据库约束强制 / 写路径只出 proposal，确认门唯一落账 / 已落账分录 append-only」）与 `confirm_proposal` 契约（DB trigger enforces balance、不平衡整笔拒绝、唯一落账门）及 `destructive` 风险面；确认待补条目 `gap:EVT-ACME-0003` 的候选规则 `rule-crossborder-inventory-outbound-draft` → 生成复式分录 `JE-EVT-ACME-0003`（借 `X-0002` 45.50 / 贷 `X-0007` 45.50，借贷相等、金额等于事件金额），事件离开待补清单（待补 3 → 2 条）、事件流转 `posted`、规则转 `active`、其余待补条目无分录、既有分录 append-only 不改写；重复确认 `GAP_NOT_FOUND`、重复投递同一事件 `DUPLICATE_EVENT_ID`，同一事件最多过账一次；不平衡负例分录（借 100.00 / 贷 90.00）被唯一落账门以 `UNBALANCED_ENTRY` 整笔拒绝，账本与待补清单逐字节不变。

## 非目标

- 不重复实现 `lib/erp-posting-gap-queue.js` 与 `test/erp-posting-gap-queue.test.mjs`，不改 `scripts/test-erp-stories.mjs` 的两条既有判据（只核验并作为证据源引用）。
- 不改 `web/public/domains.json`、`market-catalog.json`、`market-annotations.json` 与 `lib/wire-tool-risk.js` 的登记文案。
- 不改 `product-blueprints/erp.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；不在本包内归档本 change。
- 不在本仓重实现 ERP 账本内核或伪造线上 `fd-erp-ledger-mcp` 实测回执；「借贷平衡由数据库约束强制」在本仓口径器中由唯一落账门 `appendJournalEntry` 的借贷相等校验 + 不平衡整笔拒绝语义承载，并以 `confirm_proposal` 契约锚定。

## Impact

- 文档/规格：`openspec/changes/erp-posting-gap-queue-evidence/*`、`product-blueprints/erp.yaml`（links + version 10 / history）。
- 验证：沿用既有 `scripts/test-erp-stories.mjs` 与 `test/erp-posting-gap-queue.test.mjs`（无代码改动）。
