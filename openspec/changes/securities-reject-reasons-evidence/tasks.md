# Tasks

## 1. 故事证据载体（收口，不重复实现）

- [x] 1.1 核验既有实现与两条验收场景：`lib/securities-fill-receipt.js`（`REJECTION_CODES` / `DEFAULT_TRADABLE_SYMBOLS` / `PaperFillLedger`）、`lib/securities-limit-order.js`（`PaperLimitOrderLedger` 可交易标的校验）、`server/routes/securities-fill-receipts.js` 与 `server/routes/securities-limit-orders.js`（422 业务拒单映射）已提供具名原因码与不变量
- [x] 1.2 核验既有可执行探针：`scripts/test-securities-trading-stories.mjs` 的 `rejectReasonsAcc1`（`acc-sec-rj-1`）与 `rejectReasonsAcc2`（`acc-sec-rj-2`）已注册并在当前基线真跑通过
- [x] 1.3 新增 `openspec/changes/securities-reject-reasons-evidence/acceptance.yaml`：以 `command-succeeds` 将 `us-sec-reject-reasons` 的 `acc-sec-rj-1` / `acc-sec-rj-2` 绑定到 `scripts/test-securities-trading-stories.mjs` 的可复跑命令
- [x] 1.4 新增 `specs/securities-reject-reasons-evidence/spec.md` 规格增量并同步 `openspec/specs/securities-reject-reasons-evidence/spec.md`：锁住 `INSUFFICIENT_CASH` 余额不足拒单与账本不变、`SYMBOL_NOT_TRADABLE` 标的不可交易拒单及与 `INSUFFICIENT_CASH`/`INVALID_QUANTITY` 两两不同，以及「仓内账本 + 注入模拟行情源证据不构成线上带日期真实回执、故事保持 draft」的证据边界
- [x] 1.5 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`）
- [x] 1.6 以当前蓝图为底，在 `us-sec-reject-reasons` 故事上登记 `links.changes: [securities-reject-reasons-evidence]`，`version` 10→11 并追加 `history` v11（不改故事正文、acceptance 文本与 `status: draft`）
- [x] 1.7 补全 `docs/tide/sprints/sprint-20261229-061321/pkt-057-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）

## 2. 验证

- [x] 2.1 `node scripts/test-securities-trading-stories.mjs --story us-sec-reject-reasons --scenario acc-sec-rj-1` 与 `--scenario acc-sec-rj-2` → 两条均 `pass`
- [x] 2.2 `node --test lib/securities-fill-receipt.test.mjs server/routes/securities-fill-receipts.test.js lib/securities-limit-order.test.mjs server/routes/securities-limit-orders.test.js` → 47/47 pass
- [x] 2.3 `node scripts/test-securities-trading-stories.mjs --all` → 19/19 条 securities-trading 场景判据全部 `pass`（既有场景无回归）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs securities-reject-reasons-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml`、`openspec validate securities-reject-reasons-evidence --type change --strict`、`openspec validate securities-reject-reasons-evidence --type spec --strict`、`node scripts/openspec-ensure-purpose.mjs --root . --change securities-reject-reasons-evidence` 与 `git diff --check` 通过
- [x] 2.6 对象实例校验 `validateObjectDocument` → `status=present`（doc-change-summary@1.0.0 · review，errors=[]）
- [x] 2.7 Goal Loop 缺口扫描确认 `us-sec-reject-reasons` 不再以 `no-carrier` 故事缺口出现（links.changes 指向本 change，本 change 进入活跃区）

## Workflow follow-up

- 归档该 change 时确认 `specs/securities-reject-reasons-evidence/spec.md` 已与 `openspec/specs/securities-reject-reasons-evidence/spec.md` 同步（已同步落盘），归档后 Goal Loop 扫描不再出现 `us-sec-reject-reasons` 故事缺口。
- 后续若取得 `paper.finddatatech.cloud` 线上带日期的真实拒单回执，再评估是否由 Tide 结算把 `us-sec-reject-reasons` 升为 `verified`；当前不手改。