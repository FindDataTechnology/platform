# Tasks

> 新服务 `fd-payments`（独立仓/独立 DB/独立部署）。收单内核借 new-api 的 epay/stripe；额度桥用现有 `createSub2apiClient.adjustBalance`（已确认 add/subtract 双向）。迁移面 = 5 个现直连 sub2api 的模块。
>
> **交付分批**：本批交付**可验证内核**（`fd-payments/`：账本 / 对账 / 额度桥 / 收单状态机 / 分账，注入式、无 DB、`node --test` 全覆盖）。独立仓抽取、独立部署、真实渠道联调、5 模块迁移属 follow-up（见 §8），本批不碰。

## 1. 钱包账本（唯一事实源）

- [x] 1.1 钱包 DB schema：`wallets`(owner, balance) + `ledger`(id, owner, kind∈{recharge,consume,split}, amount, dimension, ref, idempotency_key, created_at)。（DDL 与行字段钉在 `fd-payments/src/schema.js`；存储契约为 `fd-payments/src/store/contract.js`；内存实现 `store/memory.js` 带幂等键唯一约束、CAS、事务回滚。生产 Postgres 适配器为 follow-up §8.1。`metadata` 列已补齐到 DDL 与 `LEDGER_FIELDS`，并由 `test/ledger.test.mjs` 钉住——见 §10。）
- [x] 1.2 入账/扣减/分账 API 全部幂等（idempotency_key 唯一约束）。（`ledger.js`；重放返回同一 entry + 同一 `balance_after`；键复用但载荷不同 → `idempotency-conflict`。负例见 `test/ledger.test.mjs`。）
- [x] 1.3 对账端点 `GET /reconcile/:owner`：核 `Σrecharge − Σconsume − Σsplit = balance + 挂账`。（`reconcile.js` + `http-api.js`；不平时抛 `reconcile-mismatch` / HTTP 409；另有 `negative-available`（花掉网关还没收到的额度——恒等式仍成立但必须亮红）、`push-missing`、`push-orphan` 三条检查。负例见 `test/reconcile.test.mjs`。）

## 2. 额度桥（钱包→网关，派生+最终一致）

- [x] 2.1 入账后调 `createSub2apiClient.adjustBalance({operation:"add"})`；退款/冲正 `subtract`。（桥以注入契约实现（`gateway-contract.js`：`{adjustBalance({userId, amountUsd, operation, idempotencyKey})}`），add/subtract 双向；真实 sub2api 接线为 follow-up §8.2。退款路径 `service.refund()` 已带 subtract 负例测试。）
- [x] 2.2 "待补额度"挂账表 + 重试；读面显示"额度未同步"。（`quota-bridge.js` 的 outbox：挂账行与入账**同事务**落库，提交后才推网关；`retryPending` 排水；`getWallet().quota` 暴露 pending + last_error。测试：桥失败挂账 → 重试补齐 → 账面余额不变。）
- [x] 2.3 先写钱包再推网关（保证"网关成功而钱包失败"不可能）；桥失败不丢、不假绿。（代码顺序 + spy 证明：网关被调用时账本行与挂账行已落库；账本写失败时网关调用次数为 0。见 `test/quota-bridge.test.mjs`。）
- [ ] 2.4 消费流水：从 sub2api usage 事件回填（迁 `sub2api-usage.js` 的读面到 fd-payments 聚合）。（follow-up §8.2：需要真实 usage 事件形状，本批不碰网络。）

## 3. 收单（渠道 adapter，复用开源）

- [x] 3.1 下单意图 `POST /topup/intent`（金额/owner/渠道）→ 渠道 adapter → 返回支付入口。（`topup.createIntent` + `epay.buildPayUrl`；同一 `intentKey` 重放返回同一单同一入口。）
- [x] 3.2 回调端点：验签 + 金额核对 + 幂等（订单 id）→ 入账 + 额度桥。签名/状态机复用 new-api 的 `service/epay.go` / `subscription_payment_epay.go` 逻辑作内核。（本仓未 vendored new-api 源码：`channels/epay.js` 实现其**协议形态**（升序拼接 + 密钥 + MD5、`TRADE_SUCCESS`、`out_trade_no` 幂等），并在文件头如实标注「等价状态机，非同源代码」；上线前以渠道文档回归验签向量（KAT 已钉在测试里）。）
- [x] 3.3 渠道 adapter 接口统一；先接 epay，Stripe 作海外可选（不进 v1 硬依赖）。（`channels/index.js`：epay 永远注册、缺配置即不可用；stripe 显式列为「v1 未交付」。）
- [x] 3.4 负例：回调重放不重复入账；金额不符/验签失败不入账。（`test/payment-callback.test.mjs`：重放 / 并发重放 / 金额不符 / 篡改验签 / 缺签 / 未知订单 / 非成功状态 七条负例。）

## 4. 多业务分账

- [x] 4.1 分账 API `POST /split`（dimension=pack/业务线/成交记）。（`split.js` + `dimensionReport()`：同一本账按 `pack:<id>` / `line:<slug>` / `market:<settleId>` 汇总。）
- [x] 4.2 市场成交：买家扣、平台抽成、供应商挂账落同一成交记同一账本，守恒校验（迁移 `gateway/market.js` 的结算到 fd-payments）。（结算逻辑已交付并测守恒（`test/split-conservation.test.mjs`，含四舍五入矩阵与余额不足整笔回滚）；`gateway/market.js` 的实际迁移属 §8.3。）

## 5. 迁移 5 个直连模块（BREAKING 内部）

- [ ] 5.1 `server/turn-pricing.js`、`gateway/market.js`、`gateway/packs.js`、`gateway/packs-internal-routes.js`、`agent-runner/manager.js`：改调 fd-payments，不再持 sub2api admin 凭据。（follow-up §8.3，本批不动。）
- [ ] 5.2 `createSub2apiClient` 收敛为 fd-payments 内部依赖；模块侧零 sub2api admin 凭据。（follow-up §8.3。）
- [ ] 5.3 语义不变：`platform-billing` 的余额闸/外部回合结算/市场成交口径不动，只换底座。（follow-up §8.3。）

## 6. 诚实边界

- [x] 6.1 渠道未配置/资质缺失 → 明确不可用 + 原因，不入账、不假"已到账"。（`availability()` + `createIntent`/`handleCallback` 双闸；HTTP 503；测试断言钱包/订单/审计三个事实一致。）
- [x] 6.2 兑换码/手动入账作为账本入账来源继续可用（兜底）。（`service.redeem()` / `manualCredit()`：渠道全挂时仍入账，同一兑换码重放不双记。）
- [ ] 6.3 网关 admin 凭据仅存于 fd-payments；模块/前端不可见。（follow-up §8.3：与 5 模块迁移同批收敛。）

## 7. 验证链

- [x] 7.1 `openspec validate add-payment-ledger-infrastructure --strict` 通过。（已跑，见交付报告。）
- [ ] 7.2 端到端：充值→钱包入账→网关额度升→消费扣减→分账→对账核平；回调重放/金额不符/桥失败三条负例各红一次。（单测级链路已覆盖（`reconcile.test.mjs` + `quota-bridge.test.mjs` + `split-conservation.test.mjs`）；**真实服务 + 真实网关**的端到端属 §8.2/§8.4。）
- [ ] 7.3 GitHub CI 绿；渠道缺失时充值如实不可用、兑换码兜底可用。**BLOCKED(needs-environment)：需 GitHub Actions。** 本批不提交、不推 CI，本机也跑不了判据的另一半（无 `node_modules`，`biome check` 无法执行）。§9 复核记录给了两个可复跑的前置事实：`fd-payments/test` 8 文件已登记进 `scripts/unit-shard.mjs` 的 `UNIT_DIRS` 并被 `unitFiles()` 收录；**覆盖率闸整体当前为红，但与本 change 无关**（三个他变更的孤儿测试文件，见下）。解除条件：在 GitHub CI 上跑 `unit` 分片 + `biome check` + 覆盖率收口 job，三条全绿才勾。

## 8. Follow-up（本批范围外，未做）

- [ ] 8.1 **生产存储**：把 `store/contract.js` 翻成 Postgres 适配器（`wallets` / `ledger` 两表 + `idempotency_key` 唯一索引 + 事务；挂账表 / 订单表同库）。原子性要求 = `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING` 再按返回行判 created/replayed。**BLOCKED(needs-environment)：本机 8GB 且无 Postgres，并发/事务/唯一索引这一条只能真库验，mock 不算。** 解除条件：一台带 Postgres 的机器（或 fd-payments 独立仓的 CI service container），跑"同键并发 INSERT 只赢一次 + 回滚不留半笔"的真库测试。
- [ ] 8.2 **网关接线**：`createQuotaBridge({gateway})` 换成 `createSub2apiClient(cfg).adjustBalance` 的薄适配；owner → sub2api userId 解析（billingAccount）、usage 事件回填（2.4）、真实 epay 商户联调与验签向量回归。**同样属环境门：需真实 sub2api + 真实商户号 + 真实 usage 事件，本机不可验。**
- [ ] 8.3 **5 模块迁移 + 凭据收敛**（§5、6.3）：turn-pricing / market / packs / packs-internal-routes / agent-runner 改调 fd-payments；`createSub2apiClient` 降为内部依赖；模块/前端零 admin 凭据。
- [ ] 8.4 **独立仓/独立部署**：抽取 `fd-payments/` 为独立仓与独立 DB、独立部署；端到端验收（7.2）与 CI（7.3）在抽取后跑。**BLOCKED(needs-environment)：需独立仓 + 独立 DB + 独立部署环境，仓内无法验。** 解除条件：抽仓完成后在独立仓跑 7.2 端到端与 7.3 CI。

## 9. 本轮复核记录（2026-12-10，基线 `ba3e98b`，macOS / node v26.13.0）

只做验证与补测，不改内核逻辑；复跑命令与真实输出：

- `node --test fd-payments/test/` → `tests 78 / pass 78 / fail 0`（补测后 79）。
  逐个文件按车道形状复跑（`node --test --test-concurrency=1 --test-timeout=60000 <file>`）→ 8 个文件全部 `exit=0`。
- `openspec validate add-payment-ledger-infrastructure --strict` → `Change 'add-payment-ledger-infrastructure' is valid`。
- `node -e 'unitFiles()'`（`scripts/unit-shard.mjs`）→ 1470 个文件，`fd-payments/test` 的 8 个文件在列（下标 18–25，落在 8 分片的第 1 片）。
- `node scripts/test-unit-shard-coverage.mjs` → **红**，但 strays 只有三个**他变更**的文件：
  `facet/browser-domain/broker.test.mjs`、`facet/browser-domain/context-store.test.mjs`、
  `openspec/changes/facet-init-pack-factory/init-drafts.test.mjs`（均于 2026-12-10 由 browser-domain /
  facet-init-pack-factory 落地，未登记车道）。`fd-payments/test/*` 不在 strays 里 —— 本 change 的登记是完整的，
  要修的是那两个 change 的登记（不在本 change 的改动面内，未动）。
- `./node_modules/.bin/biome check fd-payments` → 无法执行：本机 `node_modules` 为空（未安装）。lint 判定留给 CI（7.3）。
- 补测：`fd-payments/test/reconcile.test.mjs` 增一条 `negative-available` 负例
  （充值后桥失败 → 花掉这笔钱 ⇒ 恒等式仍成立、但 `ok:false` 且 `reconcile()` 抛错）。这是此前唯一
  实现了却没有测试覆盖的对账错误码。

## 10. 本轮复核记录（2026-12-10 第二轮，基线 `67c5e38`，macOS / node v26.13.0）

只补验证深度与列对齐，**不改账务语义**；本批无新增勾选（余下全是环境门）。

- **列对齐（1.1 的补漏）**：`store/memory.js` 一直在存 `metadata`，而 `schema.js` 的
  `LEDGER_FIELDS` 与 `PRODUCTION_DDL` 都没声明它 —— 照 DDL 建的 Postgres 适配器会把它
  静默丢掉；`schema.test.mjs` 只做 `LEDGER_FIELDS ⊆ entry`（单向），所以照样全绿。
  已补：DDL 增 `metadata JSONB NOT NULL DEFAULT '{}'::jsonb`、`LEDGER_FIELDS` 收录、
  `store/contract.js` 写明「落库列必须覆盖 LEDGER_FIELDS」。
  `test/ledger.test.mjs` 增 4 条：落库回读 / 逐列存在 / DDL 声明 / metadata 不参与幂等身份。
- **真跑路径（本仓 AGENTS.md「验证真实性」）**：`server.js`（node:http 壳）此前 0 覆盖，
  全部用例只调 `api.handle()` —— 属「构造 payload + 断言对象」。对「服务启动 / 协议适配」
  这类改动，该规则要求 MUST 至少一条真跑（真进程 / 真盘 / 真 IO / loopback 网络）。
  已补：`test/payment-callback.test.mjs` 起 127.0.0.1 临时端口，真 socket 跑
  GET query 回调（入账一次 + 重放不双记）、POST JSON 回调、坏 JSON=400、`/health`=200、
  篡改验签=400 且 `acknowledge:false` 不入账。
- 复跑：`node --test fd-payments/test/` → `tests 86 / pass 86 / fail 0`（本轮前 79）；
  逐文件车道形状（`--test-concurrency=1 --test-timeout=60000`）→ 8/8 `exit=0`。
- `node scripts/test-unit-shard-coverage.mjs` → 8/8 绿（§9 记的三条 stray 已由 `884e5ec0` 修掉）。
- `openspec validate add-payment-ledger-infrastructure --strict` → `is valid`。
- 未修，留作观察（不在本批改动面）：
  - `POST /topup/intent` **重放**时若渠道此刻不可用 → HTTP `201` 且 body
    `ok:true / available:false / payUrl:null`（全新下单是 503）。body 如实，
    spec 6.1 的字面要求满足；状态码语义可讨论，落在 `topup.js` / `http-api.js` 边界，本批不动。
  - `facet/browser-domain/{broker,context-store}.test.mjs` 在本机 `MODULE_NOT_FOUND`
    （`express` 与原生 sqlite 未安装，`node_modules` 为空）—— 依赖问题，只能在 CI 判。

## 11. 本轮复核记录（2026-12-11，基线 `ea39329`，macOS / node v26.13.0）

**本批仍然只有补测，不改账务语义、不改内核逻辑；无新增勾选（余下全是环境门 / follow-up）。**
只补了一处真实的覆盖空洞：`http-api.js` 的八条写路由此前**零用例**。

- **补的是什么、为什么**：`test/end-to-end.test.mjs`（新增 6 例）。此前 `http-api.test.mjs`
  只直接调 `api.handle()`，覆盖到下单与回调；`POST /debit`、`/credit`、`/redeem`、
  `/manual-credit`、`/refund`、`/split`、`/market/settle`、`/market/deliver` 一条都没有
  （覆盖率报表里 `http-api.js` 的 110、119-120、122-123、125-126、128-129、131-132、
  134-135、141-142 连续未覆盖）。路由前缀写错、body 透传少字段、状态码映射错位，
  「纯函数都对」的测试一个都抓不住。新用例起真 `node:http` 壳（`127.0.0.1:0`、真 socket），
  在同一份状态上把 7.2 的链条整条跑完：
  下单 `201` → 真验签回调 `200 success` → 钱包 `10000` 分且额度桥 `add 100.00` 只推一次
  → `/debit 2000` → `/market/settle`（平台 `1500` / 供应商挂 `3500`，`conserved:true`）
  → `/market/deliver` 兑现一次、重放 `replayed:true` 不双付 → 三个 owner `/reconcile` 全 `200`
  且 `formula.holds:true`。
- **负例（链上各红一次）**：回调重放三次只落一笔；金额不符 `409` + `acknowledge:false` + 钱包
  一动不动；桥失败 `parked=1000 / available=0` 且 `reconcile` 仍核平，恢复后重试 `synced:1`，
  两次推网关**同一个** `push:` 幂等键；非成功状态回调 `200 success` 但不入账（「收到」≠「入账」）。
- **顺手钉住的一处未验约定**：`amount-mismatch` 在 `errors.js:24` 映射 **409**（不是 400），
  此前只有 service 层 code 的断言，HTTP 状态码从未被任何用例钉过。现在钉住了 —— 这是
  「补上了没测」，不是「改了行为」。
- **覆盖变化（`node --test --experimental-test-coverage fd-payments/test/`）**：
  `http-api.js` 行 85.63% → **98.75%**、分支 72.29% → **93.18%**（仅剩 46-47 构造器守卫）；
  全目录行 93.27% → **94.26%**、分支 76.60% → **80.74%**；用例 86 → **92**。
- **复跑（本机真实输出）**：
  - `node --test fd-payments/test/` → `tests 92 / pass 92 / fail 0`。
  - 逐文件车道形状（`node --test --test-concurrency=1 --test-timeout=60000 <file>`）→
    9/9 `exit=0`（branch-boundary 8、end-to-end 6、http-api 10、ledger 14、payment-callback 21、
    quota-bridge 7、reconcile 9、schema 9、split-conservation 8）。
  - `node scripts/test-unit-shard-coverage.mjs` → 8/8 pass（1540 个文件；`fd-payments/` 由 8 → **9**，
    新文件按目录规则自动入车道，未改 `scripts/unit-shard.mjs`）。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `is valid`。
- **本次未做（不是漏做）**：
  - 7.2 **保持未勾**：链条的「真实服务 + 真实网关」那一半仍需 sub2api（§8.2）。本轮证的是
    「真 socket + 契约网关」，网关仍是 spy，不把它算成端到端已过。
  - 2.4 / 5.1-5.3 / 6.3 / 8.2 / 8.3 保持未勾：属 follow-up（§8）。其中 §5 的迁移依赖
    `fd-payments` 已经部署可达，而部署是 §8.4 的环境门 —— 现在改 5 个模块会把它们指向一个
    尚不存在的服务，因此不在本批动。
  - 7.3 / 8.1 / 8.4：**BLOCKED(needs-environment)**，理由见各自条目。
- **未修，留作观察（不在本批改动面）**：
  - `quota-bridge.attemptByKey`、`ledger.balance()`、`ledger.read()` 是导出但**零调用点**的
    死接口（全仓 grep 无引用）。删属于改公开面、留属于等接线，两可；本批不动，记录在案。
