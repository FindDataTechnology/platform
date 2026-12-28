# erp-posting-gap-queue-evidence Specification

## Purpose

erp 蓝图 `us-erp-posting-gap-queue`（缺过账规则的事件挂「待补」，不硬过账）的验收证据契约：以 `web/public/domains.json` erp `dossier.how_it_works` 第一/二条（「订单与外部事实进入事件流，缺过账规则就挂待补」/「规则确认后生成复式分录，借贷平衡由数据库约束」）、`market-catalog.json` 与 `market-annotations.json` / `lib/wire-tool-risk.js` 的 fd-erp-ledger-mcp 待补清单与确认门契约、以及如实标注非线上实测回执的 `test/fixtures/erp/posting-gap-queue.json` 为证据源，经 `scripts/test-erp-stories.mjs` 的 `us-erp-posting-gap-queue.acc-erp-6` / `.acc-erp-7` 两条判据复跑：缺过账规则的未匹配事件 MUST 挂进待补清单且不生成任何分录、待补条数等于未匹配事件数、不静默丢弃也不默认硬过账；操作者确认候选规则后 MUST 生成借贷相等的复式分录并让事件离开待补清单，借贷不平衡 MUST 被唯一落账门整笔拒绝；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 缺过账规则的事件挂待补且不生成分录、不静默丢弃也不默认硬过账
erp 蓝图的 `us-erp-posting-gap-queue` SHALL 以 `lib/erp-posting-gap-queue.js`（`ingestEvent` / `ingestEvents` / `listPostingGaps`）与 `scripts/test-erp-stories.mjs` 的 `us-erp-posting-gap-queue.acc-erp-6` 判据为证据对象；没有匹配 active 过账规则的事件进入账本事件流时 MUST 出现在待补清单（`status=open`、`reason=NO_MATCHING_POSTING_RULE`、`hasJournalEntry=false`），事件流记录 MUST 为 `pending_rule` 且 `entryId=null`，MUST NOT 生成任何分录；待补条数 MUST 等于未匹配事件数，每条事件 MUST 有归宿（posted 或 pending_rule），MUST NOT 静默丢弃或默认猜科目硬过账；草稿规则仅作候选、跨模板 active 规则 MUST NOT 借用。

#### Scenario: 5 条事件进入事件流，缺规则的 3 条挂待补且不生成分录
- **GIVEN** 演示租户 `acme` 的跨境模板账本（1 笔既有分录；`order.placed` active 规则；`inventory.outbound` 仅 draft 候选规则；`restaurant` 模板 active 规则不适用于跨境租户）与 `test/fixtures/erp/posting-gap-queue.json` 的 5 条事件（2 条已匹配 + 3 条缺规则）
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-posting-gap-queue --scenario acc-erp-6`
- **THEN** 退出 0 并输出 `pass us-erp-posting-gap-queue.acc-erp-6`：已匹配 active 规则 2 条（`order.placed` 120.00 / 66.80）经唯一落账门生成借贷平衡复式分录；缺过账规则 3 条（`EVT-ACME-0002` inventory.inbound 80.00、`EVT-ACME-0003` inventory.outbound 45.50、`EVT-ACME-0005` inventory.adjust 12.00）挂待补；待补清单 3 条（= 未匹配事件数），逐条 `hasJournalEntry=false`、事件流 `pending_rule`/`entryId=null`、分录数只增加已匹配条数；草稿规则仅作候选（`EVT-ACME-0003` → `rule-crossborder-inventory-outbound-draft`）、跨模板 active 规则不匹配（`EVT-ACME-0002` 无同模板规则）；仅未匹配事件进入事件流时账本分录逐字节不变、待补条数精确等于事件数；dossier `how_it_works[0]`「缺过账规则就挂待补」与 `list_posting_gaps` 契约在册

### Requirement: 操作者确认候选规则后生成复式分录并离开待补清单，借贷不等整笔拒绝
erp 蓝图的 `us-erp-posting-gap-queue` SHALL 以 `lib/erp-posting-gap-queue.js`（`confirmGapRule` / `appendJournalEntry`）与 `scripts/test-erp-stories.mjs` 的 `us-erp-posting-gap-queue.acc-erp-7` 判据为证据对象：确认待补条目与候选规则后 MUST 按确认规则生成复式分录（借/贷各一行，金额取事件金额，借贷合计相等），事件 MUST 离开待补清单并转 `posted`，确认规则转 `active`，其余待补条目 MUST NOT 产生分录，既有分录 append-only 不改写；重复确认 / 重复投递同一事件 MUST 被拒（同一事件最多过账一次）；借贷不平衡的分录 MUST 被唯一落账门以 `UNBALANCED_ENTRY` 整笔拒绝，账本与待补清单逐字节不变。

#### Scenario: 确认候选规则生成借 X-0002 45.50 / 贷 X-0007 45.50 分录并移出待补清单；不平衡负例被拒
- **GIVEN** 待补清单条目 `gap:EVT-ACME-0003`（事件 `EVT-ACME-0003` `inventory.outbound` 45.50）与候选规则 `rule-crossborder-inventory-outbound-draft`，以及不平衡负例分录（借 100.00 / 贷 90.00）
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-posting-gap-queue --scenario acc-erp-7`
- **THEN** 退出 0 并输出 `pass us-erp-posting-gap-queue.acc-erp-7`：生成复式分录 `JE-EVT-ACME-0003`（借 `X-0002` 45.50 / 贷 `X-0007` 45.50，`balanced=true`、借贷相等且等于事件金额），事件离开待补清单（待补 3 → 2 条）、事件流转 `posted`、规则转 `active`、其余待补条目 `hasJournalEntry=false`、既有分录 append-only 不改写；重复确认抛 `GAP_NOT_FOUND`、重复投递同一事件抛 `DUPLICATE_EVENT_ID`，同一事件仅 1 条分录；不平衡负例分录被唯一落账门以 `UNBALANCED_ENTRY` 整笔拒绝、账本分录与待补清单逐字节不变；dossier `how_it_works[1]`「规则确认后生成复式分录，借贷平衡由数据库约束」与 `confirm_proposal` 契约「DB trigger enforces balance / 不平衡整笔拒绝 / 唯一落账门」在册

### Requirement: us-erp-posting-gap-queue 场景声明与蓝图双侧登记
`erp-posting-gap-queue-evidence` SHALL 在 `acceptance.yaml` 声明 `us-erp-posting-gap-queue` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-erp-posting-gap-queue 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-posting-gap-queue-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-erp-posting-gap-queue.acc-erp-6`、`us-erp-posting-gap-queue.acc-erp-7`）valid；`product-blueprints/erp.yaml` 的 `us-erp-posting-gap-queue` 的 `links.changes` 含 `erp-posting-gap-queue-evidence`，且 `status` 仍为 draft
