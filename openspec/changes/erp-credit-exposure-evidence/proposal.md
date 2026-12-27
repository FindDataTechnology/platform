---
stories:
  - us-erp-credit-exposure
---

# erp 故事证据：客户额度、AR 与可用额度一眼看清

## Stories

- us-erp-credit-exposure

## Why

erp 蓝图里 `us-erp-credit-exposure`（acc-erp-8 / acc-erp-9）仍是 draft、没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法按证据判定它。

已登记的本仓真实锚：

- `web/public/domains.json` erp `dossier.example_exchange`（2026-11-30，source=platform.finddatatech.cloud · fd-erp-ledger-mcp · 2026-11-30）：agent 回执自带「额度 100,000，AR 0，占用 7.50，可用 99,992.50」；
- `web/public/domains.json` erp `demo.sample.body` / `demo.expected.zh`（as_of 2026-11-29 的 query_balance 实测回执）：`credit = {limit:"100000", ar_balance:"0", reserved:"7.50", available:"99992.50"}`；
- `market-annotations.json` fd-erp-ledger-mcp 工具契约：`query_credit`（READ，customer credit position: limit, AR balance recomputed from journal entries, reserved, available）、`reserve_credit`（WRITE，refuses with CREDIT_EXCEEDED and a breakdown when insufficient；占用为备忘跟踪、不写复式分录）、`list_credit_reservations`（READ，派生状态 reserved/expired/released，不释放不改状态）、`release_credit`（WRITE，可追溯释放）；
- `lib/wire-tool-risk.js`：`query_credit=read`、`reserve_credit=write`、`release_credit=write`、`list_credit_reservations=read`；
- `web/public/domains.json` erp `dossier.how_it_works` 第三条「余额由分录重算」；
- 兄弟仓 `fd-erp-ledger-mcp`（本机检出，commit 34e8e40）真实 `credit.py`：`credit_position` 返回 limit/ar_balance/reserved/available（AR 从 1300 分录确定性重算），`reserve_credit` 在 `amt > available` 时抛 `CREDIT_EXCEEDED` + 明细（limit/ar_balance/reserved/requested/available），且不新增占用行。

此前仓内没有把「额度位读数自洽（可用 = 额度 − AR − 占用）」与「AR + 占用 + 新单 > 额度时明确拒绝并给缺口额、不静默放行」变成可复跑判据的对象，也没有超额度拒绝回执。本次补齐最小可执行口径器、本地真跑采集的带日期超额度拒绝回执与证据声明，不改外部产品仓。

## What Changes

1. 新增 `lib/erp-credit-exposure.js`：
   - `evaluateCreditPosition(credit)`：按 BigInt 微元精确解析 limit / ar_balance / reserved / available，重算 `available = limit − AR − 占用`，读数与重算不一致时 `consistent=false` 并逐字段报差异；缺字段/非法金额/负额度/负占用 fail-closed；
   - `checkCreditOrder(position, orderAmount)`：赊销准入判断——`AR + 占用 + 新单 > 额度` 时返回 `decision="reject" / code="CREDIT_EXCEEDED"` 并给出缺口额 `gap` 与额度明细 breakdown，消息明确写「超额度」与「缺口 X」，不静默放行；额度内（含恰好用尽可用）放行并返回下单后剩余可用；不自洽额度位、非法新单金额 fail-closed；
   - `assertCreditOrderAllowed(position, orderAmount)`：拒绝时抛 `ErpCreditError("CREDIT_EXCEEDED")`，detail 带缺口额与 breakdown。
2. 新增 `scripts/capture-erp-credit-exceeded.mjs` 与冻结回执 `openspec/changes/erp-credit-exposure-evidence/receipts/acme-credit-exceeded-2026-12-28.json`：本地真跑兄弟仓 `fd-erp-ledger-mcp` 的真实 `credit.py`（`set_credit_limit` / `credit_position` / `reserve_credit`）连真实 PostgreSQL 临时测试库（采集后 DROP）：按 2026-11-30 回执口径设置 acme 演示额度（limit 100,000 / AR 0 / 占用 7.50 / 可用 99,992.50），再对金额 99,993.00 的新赊销单发起占用 → 捕获 `CREDIT_EXCEEDED` 拒绝（消息「信用额度不足：可用 99992.500000 < 请求 99993.000000」+ detail 明细），并验证被拒请求未新增占用行（1→1）、占用/可用不变、分录表不变。回执如实标注 `provenance.kind=local-real-run`「不是生产线上调用回执」，记录兄弟仓 commit 34e8e40。
3. 新增 `test/erp-credit-exposure.test.mjs`：11 条单测覆盖 acme 额度位自洽、不一致报差异、AR 非零/可用为负、缺字段与非法金额 fail-closed、超额度拒绝与缺口额、边界恰好用尽放行/超 0.01 拒绝、AR+占用同时计入敞口、已超额度时任何新单拒绝、assert 抛错明细。
4. 扩展 `scripts/test-erp-stories.mjs`：新增 `us-erp-credit-exposure.acc-erp-8` / `.acc-erp-9` 两条场景判据。
5. `acceptance.yaml` 以 `command-succeeds` 声明 2 条场景；`product-blueprints/erp.yaml` 为 `us-erp-credit-exposure` 登记 `links.changes: [erp-credit-exposure-evidence]` 并追加 history v7（version 6→7，status 保持 draft，不手改 verified）。

## 判据口径

- `acc-erp-8`：`example_exchange`（as_of 2026-11-30）agent 回执自带「额度 100,000 / AR 0 / 占用 7.50 / 可用 99,992.50」且与 2026-11-29 query_balance 实测回执 `credit` 块一致；`evaluateCreditPosition` 判自洽：额度 100,000.00 − AR 0.00 − 占用 7.50 = 可用 99,992.50；篡改可用 0.01 的负例判不自洽；`query_credit=read`（AR 由分录重算）、`reserve_credit=write`（CREDIT_EXCEEDED + breakdown、不写复式分录）、`list_credit_reservations=read`、`release_credit=write` 契约与工具面风险在册。
- `acc-erp-9`：冻结的 2026-12-28 本地真跑拒绝回执（真实 fd-erp-ledger-mcp 代码 + 真实 PostgreSQL 临时库）：起点额度位与 acc-erp-8 同口径；新单 99,993.00 使 AR 0 + 占用 7.50 + 新单 99,993.00 = 100,000.50 > 额度 100,000，缺口 0.50（= requested − available）；回执为 `CREDIT_EXCEEDED` 明确拒绝（非 200 放行），detail 含 limit / ar_balance / reserved / requested / available，`checkCreditOrder` 判 reject 且消息写「超额度」与「缺口 0.50」；被拒请求未新增占用行（1→1）、可用保持 99,992.50、分录表不变；额度边界 99,992.50 判 allow 且剩余 0.00。

## 非目标

- 不在本仓重实现 ERP 账本内核或信用额度内核，也不改兄弟仓 `fd-erp-ledger-mcp` 代码；`lib/erp-credit-exposure.js` 只作故事判据口径器。
- 不把本地真跑回执冒称生产线上调用回执；故事 status 保持 draft，不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。