---
lane: fix
stories:
  - us-sec-reject-reasons
---

# Change: securities-reject-reasons-evidence

## Why

`product-blueprints/securities-trading.yaml` 的故事 `us-sec-reject-reasons`（拒单有明确原因码，不静默失败）的实现已在基线落地（上一批 sprint-20261229-032154 的 pkt-099，commit e3f8878533）：

- `lib/securities-fill-receipt.js`：导出拒单原因码词表 `REJECTION_CODES`（`INSUFFICIENT_CASH` / `INSUFFICIENT_POSITION` / `SYMBOL_NOT_TRADABLE` / `INVALID_QUANTITY` / `MISSING_QUANTITY`）与默认可交易标的登记 `DEFAULT_TRADABLE_SYMBOLS`（`600519`、`007355`）；`PaperFillLedger` 支持 `tradableSymbols` 注入，市价单在解析后先校验标的可交易性（`SYMBOL_NOT_TRADABLE`，`field=symbol`，先于 `no_quote` 与余额校验），余额不足抛 `INSUFFICIENT_CASH`（`field=cash_balance`，说明含「余额不足」），数量不合规抛 `INVALID_QUANTITY`，拒单不改账户。
- `lib/securities-limit-order.js`：同口径 `tradableSymbols` 与 `#assertTradable` 校验，限价单未知标的抛 `SYMBOL_NOT_TRADABLE` 且不落单、不记账；余额不足/持仓不足/数量不合规统一引用 `REJECTION_CODES`。
- `server/routes/securities-fill-receipts.js` / `server/routes/securities-limit-orders.js`：把 `SYMBOL_NOT_TRADABLE`、`INVALID_QUANTITY`、`MISSING_QUANTITY` 纳入 `BUSINESS_REJECTIONS`，拒单统一映射为 HTTP 422，响应仅含 `{ok:false,error:{code,message,field,symbol}}`、不带 `receipt`/`fill`。
- `scripts/test-securities-trading-stories.mjs`：已有 `rejectReasonsAcc1`（`acc-sec-rj-1`）与 `rejectReasonsAcc2`（`acc-sec-rj-2`）两条场景判据并注册到 `CHECKS`；`lib/securities-fill-receipt.test.mjs`、`lib/securities-limit-order.test.mjs`、`server/routes/securities-fill-receipts.test.js`、`server/routes/securities-limit-orders.test.js` 已有对应单测/路由测试。

但蓝图故事没有 `links.changes`，也没有承载它的 story-evidence change 与 `acceptance.yaml` 场景声明，Tide 实时缺口扫描仍把它判成故事缺口。本 change 只做验收收口：对照验收场景核验当前行为、复用既有可执行探针与测试、建立 story-evidence change 并登记 `links.changes`，不重复实现业务逻辑、不改故事正文与 `status: draft`（不手改 verified），也不改历史归档。

## Stories

- `us-sec-reject-reasons` — 拒单有明确原因码，不静默失败（r-trader / r-quant-dev，securities-trading）。

## What Changes

1. 新增 `openspec/changes/securities-reject-reasons-evidence/acceptance.yaml`：以 `command-succeeds` 将 `us-sec-reject-reasons` 的两条验收场景 `acc-sec-rj-1` / `acc-sec-rj-2` 绑定到既有探针命令 `node scripts/test-securities-trading-stories.mjs --story us-sec-reject-reasons --scenario acc-sec-rj-1|acc-sec-rj-2`（`expect: "pass"`）。
2. 新增 `openspec/changes/securities-reject-reasons-evidence/specs/securities-reject-reasons-evidence/spec.md` 规格增量并同步 `openspec/specs/securities-reject-reasons-evidence/spec.md`：锁住余额不足 `INSUFFICIENT_CASH` 拒单（422、`ok=false`、`field=cash_balance`、无 `receipt`/`fill`、账户/持仓/成交不变、同账户小额单可成交）与标的不可交易 `SYMBOL_NOT_TRADABLE` 拒单（市价/一句话/限价一致、`field=symbol` 点名、与 `INSUFFICIENT_CASH`/`INVALID_QUANTITY` 两两不同、不落单不记账），并声明仓内账本/路由口径不等于 `paper.finddatatech.cloud` 线上带日期真实回执、故事保持 `draft`。
3. 蓝图 `product-blueprints/securities-trading.yaml`：在 `us-sec-reject-reasons` 故事上登记 `links.changes: [securities-reject-reasons-evidence]`，`version` 10→11，追加 `history` v11；不改故事正文、acceptance 文本与 `status: draft`。
4. 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`），并补全 `docs/tide/sprints/sprint-20261229-061321/pkt-057-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。

## 判据口径（复用既有实现与探针，不新增产品行为）

- `acc-sec-rj-1`：Given 模拟账户 `cash_balance=500`，100 股 @10 + 手续费 5 所需 1005；When 提交结构化市价买单与一句话市价买单「买入 100 股 600519」；Then 均返回 422 `error.code=INSUFFICIENT_CASH`（`message` 含「余额不足」、`field=cash_balance`、无 `receipt`/`fill`），账户摘要/持仓/成交逐字段不变且不入账（`fills=0`、无回执）；同一账户改下 10 股 @10 + 手续费 5 正常成交 `FILLED`（现金 395），证明是规则拒单而非系统故障。
- `acc-sec-rj-2`：Given 现金充足账户（默认可交易标的 `600519`/`007355`）；When 对标的 `999999` 提交市价单、一句话市价单「买入 100 股 999999」与限价单；Then 均返回 422 `error.code=SYMBOL_NOT_TRADABLE`（`message` 含「标的不可交易」与 `999999`、`field=symbol`、`symbol=999999`、无 `receipt`/`fill`，限价单不落单不记账），账户/订单/流水逐字段不变；对照余额不足返回 `INSUFFICIENT_CASH`、数量不合规返回 `INVALID_QUANTITY`（`field=quantity`），三种原因码两两不同；可交易标的 `600519` 正常成交（`FILLED`，现金 98995）。

## Non-goals

- 不接 `paper.finddatatech.cloud` 线上模拟盘服务，不伪造带日期的线上真实拒单回执，不把 `us-sec-reject-reasons` 改成 `verified`；
- 不改 `product-blueprints/securities-trading.yaml` 的故事正文、acceptance 文本与 `draft` 状态；
- 不改 `lib/securities-fill-receipt.js` / `lib/securities-limit-order.js` / `server/routes/securities-fill-receipts.js` / `server/routes/securities-limit-orders.js` 的既有拒单行为（本次只补证据载体与关系登记）；
- 不改历史归档 change，不触碰并行包常改的其它文件。

## Impact

- 文档/规格：`openspec/changes/securities-reject-reasons-evidence/*`、`openspec/specs/securities-reject-reasons-evidence/spec.md`、`product-blueprints/securities-trading.yaml`、`docs/tide/sprints/sprint-20261229-061321/pkt-057-change-summary/instance.json`。
- 代码：无新增/修改运行时代码；验证复用既有 `scripts/test-securities-trading-stories.mjs`（`us-sec-reject-reasons.acc-sec-rj-1|acc-sec-rj-2`）、`lib/securities-fill-receipt.test.mjs`、`lib/securities-limit-order.test.mjs`、`server/routes/securities-fill-receipts.test.js`、`server/routes/securities-limit-orders.test.js`。
- 无新增运行时依赖。