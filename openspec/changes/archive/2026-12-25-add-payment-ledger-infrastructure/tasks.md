# Tasks

> 新服务 `fd-payments`（独立仓/独立 DB/独立部署）。收单内核借 new-api 的 epay/stripe；额度桥用现有 `createSub2apiClient.adjustBalance`（已确认 add/subtract 双向）。迁移面 = 5 个现直连 sub2api 的模块。
>
> **交付分批**：本批交付**可验证内核**（`fd-payments/`：账本 / 对账 / 额度桥 / 收单状态机 / 分账，注入式、无 DB、`node --test` 全覆盖）。独立仓抽取、独立部署、真实渠道联调、5 模块迁移属 follow-up（见 §8），本批不碰。

## 1. 钱包账本（唯一事实源）

- [x] 1.1 钱包 DB schema：`wallets`(owner, balance) + `ledger`(id, owner, kind∈{recharge,consume,split}, amount, dimension, ref, idempotency_key, created_at)。（DDL 与行字段钉在 `fd-payments/src/schema.js`；存储契约为 `fd-payments/src/store/contract.js`；内存实现 `store/memory.js` 带幂等键唯一约束、CAS、事务回滚。生产 Postgres 适配器已在 §8.1 落成代码（`store/postgres.js`），真库判据仍 BLOCKED。`metadata` 列已补齐到 DDL 与 `LEDGER_FIELDS`，并由 `test/ledger.test.mjs` 钉住——见 §10。）
- [x] 1.2 入账/扣减/分账 API 全部幂等（idempotency_key 唯一约束）。（`ledger.js`；重放返回同一 entry + 同一 `balance_after`；键复用但载荷不同 → `idempotency-conflict`。负例见 `test/ledger.test.mjs`。2026-12-23 补抵扣腿旁路：`split.js#drawFromReceivables` 原先命中幂等键就直接返回旧行、不经 `samePosting`，同一成交记换 `creditSupplier` 重放会「响应说新属主、账本行记旧属主」；现按与两个 store 实现同一份身份比对拒绝，负例见 `test/split-conservation.test.mjs`「成交重放换抵扣属主」，见 §29。同日再补额度桥挂账行的同源旁路：键复用只比 owner/amount/operation/ledger_key，换 `gatewayUserId` 重放会把额度静默推给旧账号；现由 `store/posting.js#sameQuotaIntent` 两个 store 共用，负例见 `test/quota-bridge.test.mjs`「deposit 重放换 gatewayUserId」，见 §31。2026-12-23 第九轮补主键覆盖旁路：内存 `store/memory.js#appendLedger` 原先对 `state.ledger.set(draft.id, draft)` 无主键检查，换幂等键重用同一 id 会静默覆盖首笔（旧键映射指向被覆盖行），与 Postgres 适配器的主键冲突拒绝分叉；现两实现同报 `idempotency-conflict`，负例见 `test/ledger.test.mjs`「同一 id 换了幂等键」，见 §36。）
- [x] 1.3 对账端点 `GET /reconcile/:owner`：核 `Σrecharge − Σconsume − Σsplit = balance + 挂账`。（`reconcile.js` + `http-api.js`；不平时抛 `reconcile-mismatch` / HTTP 409；另有 `negative-available`（花掉网关还没收到的额度——恒等式仍成立但必须亮红）、`push-missing`、`push-orphan` 三条检查。负例见 `test/reconcile.test.mjs`。）

## 2. 额度桥（钱包→网关，派生+最终一致）

- [x] 2.1 入账后调 `createSub2apiClient.adjustBalance({operation:"add"})`；退款/冲正 `subtract`。（桥以注入契约实现（`gateway-contract.js`：`{adjustBalance({userId, amountUsd, operation, idempotencyKey})}`），add/subtract 双向；真实 sub2api 接线为 follow-up §8.2。退款路径 `service.refund()` 已带 subtract 负例测试。）
- [x] 2.2 "待补额度"挂账表 + 重试；读面显示"额度未同步"。（`quota-bridge.js` 的 outbox：挂账行与入账**同事务**落库，提交后才推网关；`retryPending` 排水；`getWallet().quota` 暴露 pending + last_error。测试：桥失败挂账 → 重试补齐 → 账面余额不变。）
- [x] 2.3 先写钱包再推网关（保证"网关成功而钱包失败"不可能）；桥失败不丢、不假绿。（代码顺序 + spy 证明：网关被调用时账本行与挂账行已落库；账本写失败时网关调用次数为 0。见 `test/quota-bridge.test.mjs`。）
- [x] 2.4 消费流水：从 sub2api usage 事件回填（迁 `sub2api-usage.js` 的读面到 fd-payments 聚合）。（**账本内核与接线均已落地**（接线为 2026-12-11 第三轮，证据见 §13）。内核：`fd-payments/src/usage.js#createUsageBackfill` —— 读端形状取本仓唯一存在的 usage 读端 `lib/sub2api-admin.js#readUserUsageToday`（`{todayActualCost, totalActualCost}`，USD 当日累计）：累计快照 → **只入账差额** → `consume` 流水；幂等键 `usage:<owner>:<day>:<累计分>`（同快照重放不双记）；`needs_push:false`（usage 已在网关侧扣过，再推 subtract 就是双扣）；累计回退如实报 `cumulative-regressed` 不猜账；批量 `run()` 单账户失败（含 `insufficient-balance`）只记录不拖累其他账户。接线：`createGatewayUsageReader(admin)`（生产读端只经 fd-payments 的 admin 端口 `readUserUsageToday`，凭据不在读端）、`createUsageFeed({store, ledger, admin, accounts, dayOf})`（账户表 + 读端 + 账本收口，`run()` 批量回填；`dayOf` 给出与网关 today 同口径的桶标签）、`report({owner, day, snapshot})`（聚合读面：同账同维 `usage:<day>` 的 `appliedMinor` / `cumulativeMinor` / `pendingMinor`，四态 `matched|backfill-pending|cumulative-regressed|uncompared`，只读不写）；`server/sub2api-usage.js` 的 admin 门改走端口 `readUsageRows`（模块不再自贴 `x-api-key`，也不再读 admin 键的值；`meteringMode` 仍只做「能不能看见计费面」的存在性判断）。测试：`fd-payments/test/usage.test.mjs` 20 例 + `gateway-admin.test.mjs` 的 `readUsageRows` parity 与 loopback 真 socket 各 1 例，见 §13。**服务门面已接通（2026-12-12 第五轮，见 §15）**：`service.js` 的 `runUsageBackfill` / `usageReport` / `startUsageDrain` / `usageDrainStatus` 与 HTTP 的 `POST /usage/backfill`、`GET /usage/:owner`、`GET /usage/drain`；未接线即 `usage-not-wired`(503)，不返回空报告。**仍未验（环境门，归 §8.2）**：真实 sub2api 的一轮「用量涨 → consume 差额入账 → reconcile 仍平」需真网关与真用量事件，本机无网关、无事件；定时进程启动与告警读者随 §8.4 独立部署（本批只交付循环 + 探针面，不宣布闭环）。**2026-12-23 第六轮补**：`POST /usage/backfill` 与 `GET /usage/drain` 的健康判定收成同一份 `usage.js#backfillHealth`——「全账户在网关查不到」两处都判红（此前探针 502-口径不一致，见 §33）。）

## 3. 收单（渠道 adapter，复用开源）

- [x] 3.1 下单意图 `POST /topup/intent`（金额/owner/渠道）→ 渠道 adapter → 返回支付入口。（`topup.createIntent` + `epay.buildPayUrl`；同一 `intentKey` 重放返回同一单同一入口。）
- [x] 3.2 回调端点：验签 + 金额核对 + 幂等（订单 id）→ 入账 + 额度桥。签名/状态机复用 new-api 的 `service/epay.go` / `subscription_payment_epay.go` 逻辑作内核。（本仓未 vendored new-api 源码：`channels/epay.js` 实现其**协议形态**（升序拼接 + 密钥 + MD5、`TRADE_SUCCESS`、`out_trade_no` 幂等），并在文件头如实标注「等价状态机，非同源代码」；上线前以渠道文档回归验签向量（KAT 已钉在测试里）。）
- [x] 3.3 渠道 adapter 接口统一；先接 epay，Stripe 作海外可选（不进 v1 硬依赖）。（`channels/index.js`：epay 永远注册、缺配置即不可用；stripe 显式列为「v1 未交付」。）
- [x] 3.4 负例：回调重放不重复入账；金额不符/验签失败不入账。（`test/payment-callback.test.mjs`：重放 / 并发重放 / 金额不符 / 篡改验签 / 缺签 / 未知订单 / 非成功状态 七条负例。）

## 4. 多业务分账

- [x] 4.1 分账 API `POST /split`（dimension=pack/业务线/成交记）。（`split.js` + `dimensionReport()`：同一本账按 `pack:<id>` / `line:<slug>` / `market:<settleId>` 汇总。）
- [x] 4.2 市场成交：买家扣、平台抽成、供应商挂账落同一成交记同一账本，守恒校验（迁移 `gateway/market.js` 的结算到 fd-payments）。（结算逻辑已交付并测守恒（`test/split-conservation.test.mjs`，含四舍五入矩阵与余额不足整笔回滚）；2026-12-12 第九轮 `gateway/market.js` 已改调 `/market/settle`，见 §8.3。2026-12-23 修 §27 记的跨供应商抵扣缺陷：抵扣腿改按收益池属主入账，见 §28。）

## 5. 迁移 5 个直连模块（BREAKING 内部）

- [x] 5.1 `server/turn-pricing.js`、`gateway/market.js`、`gateway/packs.js`、`gateway/packs-internal-routes.js`、`agent-runner/manager.js`：改调 fd-payments，不再持 sub2api admin 凭据。（**2026-12-12 第九轮：钱路已迁移。** `gateway/market.js` 的余额闸/成交/拒付改调账本端点（`payments().wallet(email)` / `settleMarket` / `refundMarket`，经 `fd-payments/src/ledger-client.js` 的 HTTP 端口）；`gateway/packs-internal-routes.js` 的 host-settle 改调 `/debit`（owner=`key.deployer`，幂等键仍 `usage_id`，不再 `findUserByKey`）。`server/turn-pricing.js` 只读定价、`agent-runner/manager.js` 本就零调用、`gateway/packs.js` 的读面/建键走 fd-payments 端口。模块内零 `adjustBalance`（`credential-boundary.test.mjs` 新增静态闸逐目录扫 `server/ gateway/ lib/`，仅 `lib/sub2api-admin.js` 豁免）。**进程级**「凭据只在 fd-payments 进程」仍归 6.3/§8.4：线上要结算必须先部署 fd-payments 并配 `PAYMENTS_BASE_URL`（未配时如实 502/503，不落第二本账）。验证：`node --test tmp/tide-verify-repro/probes.test.mjs` 15/15；`node --test fd-payments/test/` 222/222；`node --test scripts/test-market-revenue-share.mjs` 14/14（真 loopback 账本）。
- [x] 5.2 `createSub2apiClient` 收敛为 fd-payments 内部依赖；模块侧零 sub2api admin 凭据。（`lib/sub2api-admin.js` 的 importer 全仓只剩 `fd-payments/src/gateway-admin.js`（`credential-boundary.test.mjs` 逐目录扫描：`server/ gateway/ agent-runner/ lib/ fd-payments/`，测试目录豁免给 parity 用）。`SUB2API_ADMIN_KEY` / `SUB2API_MINT_KEY` / `SUB2API_BASE_URL` 的解析收进 `resolveGatewayAdminConfig()` 一处；`gateway/packs.js` 默认 `deployConfig()` 不再携带 adminKey、原先贴在上面的 `SUB2API_MINT_KEY` mint 覆盖块整段删除（窄键 mint 由端口内部完成：`createUserApiKey`/`deleteUserApiKey` 用 mint 键、其余用完整 admin 键）。§6.3 的**进程级**那一半（凭据物理上只在另一个进程里）仍归 §8.4，未勾。）
- [x] 5.3 语义不变：`platform-billing` 的余额闸/外部回合结算/市场成交口径不动，只换底座。（三条证据：①`fd-payments/test/gateway-admin.test.mjs` 的 **parity harness**——同一份假 fetch 同时驱动 `createSub2apiClient` 与 `createGatewayAdmin`，16 个操作逐个断言「线上请求（path/method/headers/body）逐字段相等 + 返回值/异常逐字段相等」，另加 code≠0 与非 JSON 错误体两条；②`credential-boundary.test.mjs` 的 8 条口径 pin（`operation: "subtract"/"add"`、`mkt_<rowId>` / `mkt_ref_<rowId>`、`amountUsd: row.chargeUsd`/`refund.chargeUsd`、`if (balance < charge)`、`shortfallUsd`、`Number((minutes * rate).toFixed(4))`、`idempotencyKey: usage_id`、`registry.hostSettlement(usage_id)`）；③`gateway-port-market.test.mjs` 用**真实路由 handler** 跑 5 条资金路径（购买扣款 / 余额闸 402 / 端口失败 502 且重放同键 / 拒付反向 `add` / 抵扣覆盖全价时不碰端口）。）

## 6. 诚实边界

- [x] 6.1 渠道未配置/资质缺失 → 明确不可用 + 原因，不入账、不假"已到账"。（`availability()` + `createIntent`/`handleCallback` 双闸；HTTP 503；测试断言钱包/订单/审计三个事实一致。）
- [x] 6.2 兑换码/手动入账作为账本入账来源继续可用（兜底）。（`service.redeem()` / `manualCredit()`：渠道全挂时仍入账，同一兑换码重放不双记。）
- [ ] 6.3 网关 admin 凭据仅存于 fd-payments；模块/前端不可见。（**未完成，保留未勾（2026-12-12 第六轮复核修正）**：代码面已收敛——全仓 `SUB2API_ADMIN|adminKey` grep 在 `server/turn-pricing.js`、`gateway/market.js`、`gateway/packs.js`、`gateway/packs-internal-routes.js`、`web/src` 零命中，`SUB2API_*` 只在 `fd-payments/src/gateway-admin.js` 解析。**但进程级不成立**：`gateway-admin.js` 读的是本进程 `process.env.SUB2API_ADMIN_KEY`，而模块跑在网关进程里；网关要能结算就必须配这把键，于是凭据物理上仍在 fd-payments 之外的进程。要真做到「仅存于 fd-payments」需独立部署 + 网络端口（§8.4），或把 5 个模块钱路整体改调账本端点（§8.3）。；2026-12-12 第九轮后代码面更严：host-settle 不再 `findUserByKey`、市场/host-settle 均无 `adjustBalance`（静态闸），但网关进程要结算仍需配 `PAYMENTS_BASE_URL`，凭据物理隔离不变，保持未勾。）
  - 验证（2026-12-11）：`grep -rn "SUB2API_ADMIN|adminKey" server/turn-pricing.js gateway/market.js gateway/packs.js gateway/packs-internal-routes.js web/src` → **0 命中**；`SUB2API` 仅现于 `fd-payments/src/gateway-admin.js`（6 处，唯一凭据边界，由 c18990585 收编）。静态闸测试见 fd-payments/test（parity 23 例）。

## 7. 验证链

- [x] 7.1 `openspec validate add-payment-ledger-infrastructure --strict` 通过。（已跑，见交付报告。）
- [ ] 7.2 端到端：充值→钱包入账→网关额度升→消费扣减→分账→对账核平；回调重放/金额不符/桥失败三条负例各红一次。（单测级链路已覆盖（`reconcile.test.mjs` + `quota-bridge.test.mjs` + `split-conservation.test.mjs`）；**真实服务 + 真实网关**的端到端属 §8.2/§8.4。）
- [ ] 7.3 GitHub CI 绿；渠道缺失时充值如实不可用、兑换码兜底可用。**BLOCKED(needs-environment)：需 GitHub Actions。** 本批不提交、不推 CI，本机也跑不了判据的另一半（无 `node_modules`，`biome check` 无法执行）。§9 复核记录给了两个可复跑的前置事实：`fd-payments/test` 8 文件已登记进 `scripts/unit-shard.mjs` 的 `UNIT_DIRS` 并被 `unitFiles()` 收录；**覆盖率闸整体当前为红，但与本 change 无关**（三个他变更的孤儿测试文件，见下）。解除条件：在 GitHub CI 上跑 `unit` 分片 + `biome check` + 覆盖率收口 job，三条全绿才勾。

## 8. Follow-up（本批范围外，未做）

- [ ] 8.1 **生产存储**：把 `store/contract.js` 翻成 Postgres 适配器（`wallets` / `ledger` 两表 + `idempotency_key` 唯一索引 + 事务；挂账表 / 订单表同库）。原子性要求 = `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING` 再按返回行判 created/replayed。**BLOCKED(needs-environment)：本机 8GB 且无 Postgres，并发/事务/唯一索引这一条只能真库验，mock 不算。** 解除条件：一台带 Postgres 的机器（或 fd-payments 独立仓的 CI service container），跑"同键并发 INSERT 只赢一次 + 回滚不留半笔"的真库测试。
  - **代码已交付（2026-12-11 第四轮）；本项仍不勾**——上面那条"真库才成立"的判据一条都没被替代。
  - 适配器：`fd-payments/src/store/postgres.js` 实现全部 17 个方法。`appendLedger` 的顺序即幂等证明：先 `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING` 抢键 → 返回空只读旧行、**不发余额 UPDATE** → 返回行才 `UPDATE wallets SET balance = balance + $delta WHERE owner = $1 AND balance + $delta >= 0 RETURNING` → 回填 `balance_after`；查重键 + 写行 + 改余额整段一个事务。落库列由 `schema.js` 的 `*_FIELDS` 字面拼进 SQL（少一列会先红在测试里）。
  - 校验与幂等身份比对抽到 `fd-payments/src/store/posting.js`，内存实现（`store/memory.js`）与 Postgres 适配器引同一份——「什么叫合法、什么叫同一笔」只有一个答案。
  - 测试：`fd-payments/test/postgres-store.test.mjs` 27 例，注入假 pg 驱动（未真连库）。`node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/postgres-store.test.mjs` → `tests 27 / pass 27 / fail 0`；`postgres.js` 行覆盖 **100%** / 分支 **91.89%** / 函数 98.55%。
  - 红绿对照（变异实验，在 `/tmp` 副本上做，不碰工作树）：删 `ON CONFLICT (idempotency_key) DO NOTHING` → 列对齐用例红；删 `AND balance + $2 >= 0` → 余额不足用例红；把冲突分支改成失明（`=== 0` → `=== -1`）→ 重放/冲突两用例红。三条变异都判红，说明这组用例不是恒绿。
  - 与内存实现的同账对照：`payments.deposit → debit → settleMarket → deliverSupplierShare → getWallet → reconcile` 两套 store 逐字段相等（id 除外），三个 owner 对账全平。
  - **仍欠（本机做不了）**：真 Postgres 上"同键并发 INSERT 只赢一次 + 回滚不留半笔 + 唯一索引真实存在"；`node_modules` 为空，`biome check` 也判给 CI。
- [ ] 8.2 **网关接线**：`createQuotaBridge({gateway})` 换成 `createSub2apiClient(cfg).adjustBalance` 的薄适配；owner → sub2api userId 解析（billingAccount）、真实 epay 商户联调与验签向量回归。**同样属环境门：需真实 sub2api + 真实商户号 + 真实 usage 事件，本机不可验。**（usage 回填的模块面已在 §13 接通：端口读端 + 聚合读面 + `createUsageFeed`；欠的只是「真网关跑一轮」与本项其余联调。）
- [x] 8.3 **5 模块迁移 + 凭据收敛**（§5、6.3）：turn-pricing / market / packs / packs-internal-routes / agent-runner 改调 fd-payments；`createSub2apiClient` 降为内部依赖；模块/前端零 admin 凭据。（**2026-12-12 第九轮完成钱路。** `fd-payments/src/split.js`：`settleMarket` 增 `creditUsed`（抵扣从供应商挂账应收**兑现后扣减**，FIFO、幂等键 `mkt:<id>:credit`），新增 `refundMarket`（settle 的反向腿：买家回现金、供应商回抵扣应收/退分成、平台退抽成，键 `mkt:<id>:refund:*`）；`POST /market/refund` 上线。`gateway/market.js` 只经 `deps.payments`（缺省 `createLedgerClient()`）记账，`market_purchases` 退回成交记（权益/归属/收益投影）。同批改钉：`scripts/test-market-revenue-share.mjs` 的 `deps.sub2api`/`mkt_<rowId>` 钉法改成**真 fd-payments 服务 + loopback socket + 生产客户端**（故障注入只模拟账本不可达）；`credential-boundary.test.mjs` 的市场/host-settle 口径钉改为「只走账本端点」并新增零 `adjustBalance` 静态闸；`gateway-port-market.test.mjs` 6 条按账本端口重写；`scripts/test-platform-billing.mjs` 的 host-settle 三条改断言账本端口（分、owner、幂等键、下线 503）。证据：`split-conservation.test.mjs` 12/12（新增 4 条抵扣/拒付守恒）、`ledger-client.test.mjs` 5/5（真 socket）、`gateway-port-market.test.mjs` 6/6、`scripts/test-market-revenue-share.mjs` 14/14、`fd-payments/test/` 222/222。**仍不勾的环境门**：7.2 真服务+真网关、8.2 网关联调、8.4 独立仓/独立部署（部署可达性）。
  - 已交付（2026-12-11，c18990585）：turn-pricing(3)/market(3)/packs(9)/packs-internal-routes(2) 均改调 `createGatewayAdmin`（fd-payments 模块的端口，不再 import `createSub2apiClient`）；agent-runner 本就零调用（静态闸钉住）；6.3 的凭据 grep 零命中；gateway-admin parity 23 例。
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

## 12. 本轮复核记录（2026-12-11 第二轮，基线 `64a3d647`，macOS / node v26.13.0）

**本批做的是 tasks 2.4（账本内核）与 5.1 / 5.2 / 5.3（5 模块迁移的凭据收敛）。**
不改账务语义；7.3 / 8.1 / 8.4 仍 BLOCKED(needs-environment)，未动。

- **新增文件**
  - `fd-payments/src/gateway-admin.js` —— 凭据边界 + admin 端口 + `createQuotaGateway`（design D3 的生产适配，落成真代码而非 TODO）。
  - `fd-payments/src/usage.js` —— 2.4 的账本内核（快照 → 差额 → consume）。
  - `fd-payments/test/{gateway-admin,credential-boundary,gateway-port-market,usage}.test.mjs`。
- **改动文件**：`server/turn-pricing.js`、`gateway/market.js`、`gateway/packs.js`、`gateway/packs-internal-routes.js`、`lib/sub2api-admin.js`（只加头注，声明自己是 fd-payments 内部依赖）、`fd-payments/src/index.js`（导出面）。
- **没改 `agent-runner/manager.js`**：它本来就没有 sub2api 调用（只有 `manager.js:1491` 一行注释提到旧路径）；「早已零凭据」由 `credential-boundary.test.mjs` 钉住，而不是假装改过。
- **复跑（本机真实输出）**：
  - `node --test fd-payments/test/` → `tests 135 / pass 135 / fail 0`（本批前 92，+43：gateway-admin 23、credential-boundary 6、gateway-port-market 5、usage 9）。
  - 逐文件车道形状（`node --test --test-concurrency=1 --test-timeout=60000 <file>`）→ 4 个新文件 `exit=0`。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`；`unitFiles()` 1559 个文件，`fd-payments/test` 13 个文件在列（新增 4 个按目录规则自动入车道，未改 `scripts/unit-shard.mjs`）。
  - `node --check` 8 个改动文件全部通过（含 `gateway/packs.js` / `packs-internal-routes.js`）。
- **本机跑不了的（不是漏跑）**：
  - `scripts/test-market-revenue-share.mjs`、`scripts/test-platform-billing.mjs`、`scripts/test-agent-serving.mjs`、`scripts/test-turn-pricing.mjs` 依赖 `express` / `better-sqlite3`，本机 `node_modules` 为空（8GB 机器不装依赖），只能在 CI 判。替代证据：`gateway-port-market.test.mjs` 用真实 `registerMarketRoutes` handler + 薄壳跑资金路径；`gateway-admin.test.mjs` 的 parity 用同一份假 fetch 对比新旧两个客户端。
  - `biome check fd-payments` 同因（无 `node_modules`）无法执行；lint 判定留给 7.3。
- **留给下一批的（如实记录）**：§6.3 的进程级隔离（凭据只在另一个进程里）随 §8.4；市场/host-settle 的**账本级**重路由要在能改 `scripts/test-market-revenue-share.mjs` 的改动面里做（该文件把 `deps.sub2api` 与 `mkt_<rowId>` 钉成已验收契约，本簇白名单外）。

## 13. 本轮复核记录（2026-12-11 第三轮，基线 `020d8c1db`，macOS / node v20.20.2）

**本批做的是 tasks 2.4 的接线**（上一轮只落了账本内核，见 §12）。不改账务语义；
7.3 / 8.1 / 8.4 仍 BLOCKED(needs-environment)，未动。

- **接线面（新改的文件 / 函数）**
  - `fd-payments/src/usage.js:164` `report({owner, day, snapshot})` —— **聚合读面**：同一本账按
    `usage:<day>` 维度聚合 consume（`kind==="consume" && direction==="debit" && dimension===usage:<day>`），
    给出 `appliedMinor` / `cumulativeMinor` / `pendingMinor` 与四态 `state`（`matched` /
    `backfill-pending` / `cumulative-regressed` / `uncompared`）。只读、不写账、不另立游标表；
    没给快照时 `state:uncompared`，绝不把「读不到」当 0 平账。
  - `fd-payments/src/usage.js:204` `createGatewayUsageReader(admin)` —— **生产读端**：只经
    fd-payments 的 admin 端口 `readUserUsageToday(gatewayUserId)`；端口 degraded 抛
    `gateway-misconfigured`（不把「读不到」当没花钱）；`null` 快照原样透传（run() 记 `no-usage-snapshot`）。
  - `fd-payments/src/usage.js:229` `createUsageFeed({store, ledger, admin, accounts, dayOf})` —— **接线收口**：
    账户表（数组或 async 函数，每次 run 重取）+ 读端 + 回填内核 + 读面；`run()` 批量、单账户失败逐条如实记；
    `dayOf` 决定桶标签（**须与网关 today 同口径**，默认 UTC 日只是确定的退路，账户自带 `day` 优先）。
  - `server/sub2api-usage.js:115` `usagePageReader` —— admin 门改走端口 `readUsageRows`：模块
    不再自贴 `x-api-key`、不再读 admin 键的**值**（只经端口的 `describe().configured` 判门开没开）；
    用户门（`LLM_BASE_URL + LLM_API_KEY`）保持原 fallback，线上字节不变。
  - `lib/sub2api-admin.js:218` `readUsageRows` + `fd-payments/src/gateway-admin.js:72` 转发 ——
    admin usage 行读的唯一实现（路径 / 查询顺序 / 凭据 / 信封解包），避免读面再抄一份 HTTP 约定。
  - `fd-payments/src/index.js:6` 导出 `createGatewayUsageReader` / `createUsageFeed`。
- **复跑（本机真实输出）**
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage.test.mjs`
    → `tests 20 / pass 20 / fail 0`（本批前 9；新增 11 例：读端 3、聚合读面 3、接线 5）。
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/gateway-admin.test.mjs`
    → `tests 25 / pass 25 / fail 0`（新增 `readUsageRows` parity 1 例 + loopback 真 socket 1 例）。
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/credential-boundary.test.mjs`
    → `tests 7 / pass 7 / fail 0`（新增静态闸：usage 读面不得自贴 `x-api-key`、必须从 fd-payments 端口取行）。
  - `node --test fd-payments/test/` → `tests 150 / pass 150 / fail 0`（本批前 135）。
  - `node --test --test-concurrency=1 scripts/test-sub2api-usage.mjs` → `tests 11 / pass 11 / fail 0`
    —— 这是**未改**的既有契约（admin 门路径 / 查询顺序 / `x-api-key`、用户门 Bearer、分页与窗口过滤、缓存），
    换读面后原样绿：证明「只换凭据归属，不改线上字节」。
  - `node scripts/test-unit-shard-coverage.mjs` → **7/8**，红的是
    `packs/mcp-local/mcp-local-plugin.test.mjs`、`packs/proxy-local/proxy-local-plugin.test.mjs`
    两个**他变更**（`e6a0aae04` tide/local-plugins，基线即存在）的孤儿车道登记，与本 change 无关
    （`fd-payments/test/*` 不在 strays 里）。未动 `scripts/unit-shard.mjs`：修别人的登记不属本簇改动面。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change ... is valid`。
  - **真跑路径**（AGENTS.md「验证真实性」，协议适配类改动）：`gateway-admin.test.mjs` 起
    `127.0.0.1:0` 真 `node:http`，真 fetch 跑 `readUsageRows`，断言 `/api/v1/admin/usage?`、
    `start_date=…`、`sort_order=desc`、`page=2`、`page_size=50`、`x-api-key: admin-live`、
    `accept: application/json` 与 `{code:0,data:{items,pages}}` 信封解包。
- **本机跑不了的（不是漏跑）**
  - `scripts/test-task-cost-stamper.mjs`（usage 读面的唯一运行时消费方）→
    `ERR_MODULE_NOT_FOUND: better-sqlite3`：本机 `node_modules` 为空（8GB 机器不装依赖），与 §12 同因。
    其 usage 读的线上字节由 `scripts/test-sub2api-usage.mjs` 11/11 钉住，整文件判给 CI。
  - `biome check fd-payments` 同因无法执行；lint 判定留给 7.3。
- **仍未做（如实，不勾）**
  - 真实 sub2api 一轮（§8.2）：本机无网关、无真实 usage 事件；已证到「端口形状 → 读端 → consume
    → reconcile 核平」为止（含真实端口返回形状的一条用例）。
  - 把 `createUsageFeed` 挂到 fd-payments 服务的定时排水：`fd-payments/src/service.js` / `http-api.js`
    加门面方法不在本簇白名单，且服务尚未独立部署（§8.4）；本批在模块面接通并由测试驱动。

## 14. 本轮复核记录（2026-12-11 第四轮，基线 `ef7dc5c9f`，macOS / node v26.13.0）

**本批做的是 §8.1 的代码一半**（Postgres 适配器 + 假驱动单测）。账务语义零改动；
7.3 / 8.4 与 8.1 的**真库判据**仍 BLOCKED(needs-environment)，未勾、未假装验过。

- **新增文件**
  - `fd-payments/src/store/postgres.js` —— 17 个方法的 Postgres 适配器。`appendLedger` =
    `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING` 抢键 → 冲突只读旧行
    （余额 UPDATE 根本不发）→ 返回行才动余额（`balance + $delta >= 0` 谓词 + `RETURNING`）→
    回填 `balance_after`，整段一个事务；扣不动 → `insufficient-balance` → 整段回滚。
    驱动只认 `query(sql, params)`；有 `connect()` 即 Pool（事务独占连接），否则单连接（事务串行化）。
  - `fd-payments/src/store/posting.js` —— 输入规范化 + 幂等身份比对（`normalizeLedgerEntry` /
    `samePosting` / `requireString`），内存实现与 Postgres 适配器**共用同一份**，杜绝「一个收一个退」。
  - `fd-payments/test/postgres-store.test.mjs` —— 27 例，注入假 pg 驱动（未连库）。
- **改动文件**：`fd-payments/src/store/memory.js`（删掉本地校验/比对，改从 `posting.js` 引；行为不变）、
  `fd-payments/src/store/contract.js`（头注指向两个实现）、`fd-payments/src/index.js`（导出 `createPostgresStore`）。
  `schema.js` / DDL 未改：`ledger_idempotency_key_uniq` 与 `balance >= 0` 早已在 DDL 里。
- **复跑（本机真实输出）**
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/postgres-store.test.mjs`
    → `tests 27 / pass 27 / fail 0`；`node --test --experimental-test-coverage` 同文件 →
    `postgres.js` 行 **100%** / 分支 **91.89%** / 函数 98.55%（未覆盖的 4 行是三条「库里出现脏行」的兜底 throw）。
  - `node --test fd-payments/test/` → `tests 176 / pass 176 / fail 0`（本批前 **149**，+27）。
  - 逐文件车道形状（`--test-concurrency=1 --test-timeout=60000`）→ 14/14 `exit=0`
    （branch-boundary 8、credential-boundary 7、end-to-end 6、gateway-admin 25、gateway-port-market 5、
    http-api 10、ledger 14、payment-callback 21、**postgres-store 27**、quota-bridge 7、reconcile 9、
    schema 9、split-conservation 8、usage 20）。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`（§13 记的 7/8 已复绿）；
    `unitFiles()` 1570 个文件，`fd-payments/test` **14** 个在列（新文件按目录规则自动入车道，未改 `scripts/unit-shard.mjs`）。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change ... is valid`。
  - `node -e 'import("./fd-payments/src/index.js")'` → 正常加载（新增导出带 `node:crypto`，服务端可用；
    `web/src` 不 import fd-payments，无浏览器打包面）。
- **红绿对照（变异实验，在 `/tmp` 副本上，不碰工作树）**
  - 删 `ON CONFLICT (idempotency_key) DO NOTHING` → 「落库列逐列等于 *_FIELDS」红（1/27）。
  - 删 `AND balance + $2 >= 0` → 「余额不足…不留半笔」红（1/27）。
  - 冲突分支失明（`affected(inserted) === 0` → `=== -1`）→ 重放 / 冲突两用例红（2/27）。
- **本机跑不了的（不是漏跑）**
  - 真 Postgres：本机无库、8GB 不装依赖。并发/唯一索引/事务回滚这一条**只能真库验**，
    假驱动只证「语句形状 + 参数绑定 + 按返回行分叉」，故 8.1 保持未勾。
  - `biome check fd-payments`：`node_modules` 为空，同 §9/§13，判给 CI（7.3）。
- **未做（如实，不勾）**：7.2 端到端（需真服务 + 真网关）、7.3 CI、8.2 网关联调、8.4 独立仓/独立部署。

## 15. 本轮复核记录（2026-12-12 第五轮，基线 `506e06a7f`，macOS / node v20.20.2）

**本批做的是 tasks 2.4 的「服务门面」**：§13 记的「`service.js` / `http-api.js` 加门面方法不在本簇白名单」
已不成立（本轮白名单含这两个文件），于是把「回填内核已通、服务端却够不着」的那一格接上。
**账务语义零改动；7.2 / 7.3 / 8.1 / 8.2 / 8.4 仍不勾（环境门）。**

- **改动（path:line）**
  - `fd-payments/src/service.js:47` 组合根：注入 `usage` / `usageFeed`，回填与账本共用**同一个** store+ledger（不立第二本账）。
  - `fd-payments/src/service.js:205` `runUsageBackfill`；`:213` `usageReport`（给了 `gatewayUserId` 才取快照；快照 `null` ⇒ `uncompared`，不当 0）；`:229` `startUsageDrain`（tick 可驱动、in-flight 不叠跑、循环级失败进 `stats`）；`:295` `usageDrainStatus`（没启动如实答）。
  - `fd-payments/src/http-api.js:80` `GET /usage/drain`；`:85` `GET /usage/:owner`；`:150` `POST /usage/backfill`。
  - `fd-payments/src/errors.js:31` `usage-not-wired` → 503（没接线就是 503，不是空 200）。
  - `fd-payments/src/usage.js:264` feed 暴露 `read`（读面取网关快照的唯一出口）。
  - `fd-payments/test/support.mjs` `createTestService` 透传可选 `usage`（缺省即未接线）。
  - 新文件 `fd-payments/test/usage-facade.test.mjs`（18 例）。
- **复跑（本机真实输出）**
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage-facade.test.mjs` → `tests 18 / pass 18 / fail 0`。
  - `node --test fd-payments/test/` → `tests 194 / pass 194 / fail 0`（本批前 176，+18；此前记的「195 / 177」是笔误，以审核复跑 194 为准——见 §16）。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`；`unitFiles()` 1578，`fd-payments/test` **15** 个文件在列（新文件按目录规则自动入车道，未改 `scripts/unit-shard.mjs`）。
  - `./node_modules/.bin/biome check fd-payments` → `Checked 38 files`、`Found 3 warnings`（均在既有 `credential-boundary.test.mjs:106-107`、`gateway-port-market.test.mjs:159`，非本批新增；rc=0）。
  - `node --check` 6 个改动文件全部通过。
- **红绿对照（变异实验，`/tmp/fdmut` 副本 + `lib` 兄弟目录软链；基线 18/18 绿）**
  - M1 删「没接线就拒绝」闸（`if (false && !usageFeed)`）→ **2 红**。
  - M2 `/usage/drain` 段名写错 → **2 红**（HTTP 纯函数 + 真 socket 各一）。
  - M3 删 in-flight 闸 → **1 红**（"不叠跑"用 200ms race 显式判红，不再以死锁形式出现）。
  - M4 把「读不到」兑现成 `{todayActualCost:0}` → **1 红**（null 快照 ⇒ `uncompared` 的用例）。
  - 过程记录：M3 首版把用例自己挂死（断言先于 `release()`），已改成先 release 再断言 + race；
    M4 首版没被判红（缺「读端返回 null」用例），补上后才红 —— 这两处都是变异实验逼出来的，不是事后编的。
- **真跑路径（AGENTS.md「验证真实性」，协议适配类改动）**
  - `usage-facade.test.mjs` 末例起 `127.0.0.1:0` 真 `node:http`，真 fetch 跑 `POST /usage/backfill`
    → 入账后余额 975 分 → `GET /usage/alice?day=2023-11-14&gatewayUserId=42` ⇒ `state:matched`
    → `GET /usage/drain` ⇒ `running:false` → `GET /wallet/alice` ⇒ 975。
- **本机跑不了的（不是漏跑）**
  - `openspec validate ... --strict`：本机 `openspec` 二进制不存在（`command -v openspec` 空 → 记 `NOT_WIRED`）。
    本轮**未改 spec delta**（只改 tasks.md 记录），7.1 的勾仍以 §9–§14 的历次 `is valid` 为据，下一轮有二进制再复跑。
  - 真 sub2api 一轮（§8.2）、真 Postgres（§8.1）、独立部署/定时进程与告警读者（§8.4）、CI（7.3）：
    环境门，照旧 **BLOCKED(needs-environment)**，判据一条未被替代。
  - 「定时进程 + 告警读者」只交付了**循环与探针面**（`startUsageDrain` / `GET /usage/drain`），
    没有挂到任何常驻进程上 ⇒ **不宣布 2.4 闭环**，闭环判据仍归 §8.4。
- **仍未做（如实，不勾）**：7.2 端到端（需真服务 + 真网关）、7.3 CI、8.2 网关联调、8.4 独立仓/独立部署。

## 16. 本轮复核记录（2026-12-12 第六轮，基线 `506e06a7f`，macOS / node v26.13.0）

**本批做的是审核（notes/review.md，round 1 block）点名的四条代码缺陷**（find-04/05/06/07），
账务语义不变；7.2 / 7.3 / 8.1 / 8.2 / 8.3 / 8.4 仍不勾（环境门或未交付，见下）。

- **find-04 并发回填双扣**（`usage.js`）：把「读已入账 → 算差额 → 写流水」收进 feed 级单条 promise 链
  （`serialize`；`ingest` 是串行入口，`ingestLocked` 是决策体）。drain tick 与 `POST /usage/backfill`
  走同一个 feed、共用同一条链。单进程内的保证；多副本的同一不变式仍归 store 唯一约束
  （§8.1/§8.4），本锁不假装做到那一步。
  测试：`usage.test.mjs` 新增 2 例——①「串行链本身」用**事务不排队**的假 store（= Postgres pool
  并发事务的真形态）：删掉串行链即红（25+60=85≠60）；②服务级「两个 run 并发，累计 25→60，
  consume 之和 == 60」。内存 store 的 transaction 自己会排队，会掩盖竞态，所以①必须存在。
- **find-05 探针假绿**（`service.js#usageDrainStatus` / `http-api.js`）：四个字段分开答——
  `wired`（有没有回填能力）、`running`（真有定时器；`manual:true` 表示手工驱动）、
  `fresh`/`ageMs`/`staleAfterMs`（最近一轮是否在 2×everyMs 窗口内）、`ok`（三者合取 + 最近一轮没失败）。
  `reason` ∈ `usage-not-wired|drain-not-started|manual-drive|not-yet-ticked|stalled|last-tick-failed`。
  `GET /usage/drain` 不再无条件盖 `ok:true`（端点只透传服务派生值）。
- **find-06 入参静默吞**（`usage.js#createUsageFeed.run`）：非数组 `accounts`、未知顶层键
  （`account` vs `accounts` 不再触发全量回填）、非对象账户项一律 `invalid-argument`；
  HTTP 映射 400，钱包一动不动。
- **find-07 配置可换账本**（`service.js#pickUsageConfig`）：usage 配置只接受
  `admin / readUsage / accounts / dayOf`；`store`/`ledger` 与未知键一律拒绝；
  注入的 `usageFeed` 必须与服务 store/ledger 同源（不同源直接抛「拒绝第二本账」）。
- **find-08 台账数字/勾选**：§15 的「195 / 177」笔误改为 194 / 176（审核复跑为准）；
  5.1 / 6.3 / 8.3 由 [x] 改回 [ ] 并写明剩余项（钱路未迁移、进程级凭据未收敛），不再自相矛盾。
- **find-09 delta 措辞**：`specs/payment-ledger/spec.md` 的收单条由「MUST NOT 手写协议细节」改为
  「SHOULD 复用开源实现；跨语言不可直接复用时 MAY 等价实现，但 MUST 用渠道文档 KAT 钉住签名与状态机，
  并在 tasks 记录差异」——与已交付的 `channels/epay.js`（等价状态机 + KAT）对齐。

- **复跑（本机真实输出）**：
  - `node --test fd-payments/test/` → `tests 201 / pass 201 / fail 0`（审核复跑 194 + 本轮新增 7：usage +3、facade +4）。
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage.test.mjs` → `tests 23 / pass 23 / fail 0`。
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage-facade.test.mjs` → `tests 22 / pass 22 / fail 0`。
  - `node --check fd-payments/src/{usage,service,http-api}.js` → 全部通过。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change 'add-payment-ledger-infrastructure' is valid`（rc=0；本机已有二进制，§15 记的 NOT_WIRED 是当时状态）。
  - `node_modules/.bin/biome check <改动的 5 个 js/mjs>` → `Checked 5 files ... No fixes applied`（仅 biome.json schema 版本告警，非 lint 错误）。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`。
- **红绿对照（变异实验，`/tmp/fdmut` 副本 + 仓库 `lib` 软链；基线 201/201 绿）**：
  - M1 删 feed 串行链（`ingest` 直调 `ingestLocked`）→「串行链本身」红（差额和 85≠60）。
  - M2 探针 `ok` 恒 true → manual / last-tick-failed / stalled 三例红。
  - M3 删未知键与非数组闸 →「入参写错必须响亮失败」红。
  - M4 允许 usage 配置覆盖 store、放行异源 feed →「配置不能换掉账本」红。
- **仍然不做（如实）**：
  - **find-01 / find-02（R6 / R2 / R5 的生产面）**：5 个模块的钱路改调账本端点、市场成交落同一本账、
    凭据进程级隔离——跨 `gateway/`、`server/`、`agent-runner/`、`fd-payments/` 多个子项目，且依赖
    fd-payments 部署可达（§8.4）；按岗位约束 ⑤（subproject-task）报回调度岗，不在本簇自行拍板。
    tasks 5.1 / 6.3 / 8.3 已据此改回未勾。
  - 7.2 端到端（真服务 + 真网关）、7.3 CI、8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署：
    环境门，**BLOCKED(needs-environment)**，判据一条未被替代。
  - 注记：本工作树本轮同时被另一个波次（backlog-1797068198171-xungq0）的实施会话写入，两轮改动
    已合并收敛（本轮在此基础上补串行链与探针/入参/配置闸）；调度侧应避免同一 change 双波次同树并发。


## 17. 本轮复核记录（2026-12-12 第七轮，基线 `cf8ea6a27`，macOS / node v26.13.0）

**本批做的是审核第 2 轮（notes/review-round2.md）的 must-fix 1 与 should-fix 2/3，
外加 nice-to-have 4/5。账务语义零改动；环境门任务一个都没勾。**

- **must-fix 1 探针假绿**（`fd-payments/src/usage.js:223` / `src/service.js:391`）：`run()` 不再
  用一个 `skipped` 混装三种结果，分开数 `failed`（异常）/ `noNewUsage` / `noSnapshot`；
  排水探针 `ok` 追加「最近一轮 attempted>0 且 failed<attempted」，`reason` 新增
  `no-accounts`（attempted===0）与 `all-accounts-failed`，并把顺序改成
  循环级失败 → 没跑过 → 没账户 → 全账户失败 → 手工驱动 → 停滞（更具体的先报）。
  `GET /usage/drain` 只是透传，未改路由。
- **should-fix 2 缺失字段当 0**：新增 `todayCostMinor()`（`usage.js:57`），
  `ingestLocked`（`:115`）与 `report`（`:267`）都不再写 `?? 0`；`{}` / `null` / 拼错键
  → `invalid-argument`（回填逐条记 failed、读面直接抛），显式 0 仍合法。
- **should-fix 3 多副本双扣**：store 契约新增可选 `lockOwner(owner)`（`store/contract.js`
  文档）；内存实现空操作（事务已全局串行，`store/memory.js:314`）；Postgres 实现
  `SELECT pg_advisory_xact_lock(hashtext($1))`（`store/postgres.js:146` / `:545` / `:573`）。
  回填在事务内**先取锁再读已入账**（`usage.js:122`）。旧注释「唯一约束兜底」是错的
  （键按累计派生，两副本键不同），已改。
- **nice-to-have 4/5**（`service.js:264` / `:279`）：`everyMs` 上界 2^31-1（setInterval 溢出）；
  二次 `startUsageDrain` 配置不同 → `invalid-argument`（要换先 `stop()`），相同才复用。
- **复跑（本机真实输出）**
  - `node --test fd-payments/test/` → `tests 207 / pass 207 / fail 0`（本批前 201，+6：
    postgres 1、usage 2、facade 3）。
  - 逐文件车道形状 `node --test --test-concurrency=1 --test-timeout=60000 <file>` →
    `usage.test.mjs exit=0` / `usage-facade.test.mjs exit=0` / `postgres-store.test.mjs exit=0`。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change ... is valid`。
  - `node_modules/.bin/biome check`（8 个改动文件）→ `Checked 8 files ... No fixes applied`
    （只有 biome.json schema 版本告警）。
- **红绿对照（变异实验，`/tmp/fdmut7` 副本 + `/tmp/lib` 软链；基线 207/207 绿）**
  - M1 删 `no-accounts` / `all-accounts-failed` 两个 reason 分支（ok 退回只看 reason）→ 2 红。
  - M2 把 `todayActualCost` 的 `?? 0` 放回 ingest/report 两处 → 「快照缺字段」1 红。
  - M3 删事务内 `tx.lockOwner` 调用 → 「多副本互斥」1 红。
  - M4 删 `everyMs` 上界 + 二次启动配置闸 → 参数闸 / 二次启动 2 红。
  - M5 删 `bind()` 里的 `lockOwner` → pg 契约与本轮新锁用例 2 红。
- **仍未做（如实，不勾）**
  - `node scripts/test-unit-shard-coverage.mjs` → **7/8 红**：唯一 stray 是
    `tmp/tide-verify-repro/probes.test.mjs`（他轮验证会话留在仓内的未跟踪复现文件，`git ls-files` 无它，
    非本 change 文件、也不在白名单内可清理）；`fd-payments/test/*` 不在 strays 里。
  - 5.1 / 6.3 / 7.2 / 7.3 / 8.1 / 8.2 / 8.3 / 8.4 照旧未勾。审核第 2 轮「给下一轮的输入 1」
    （R6/R2/R5 的交付面二选一：接钱路 or 拆出本 delta）是**方案分叉**，且拆 delta 要新开
    change（不在本簇白名单），按岗位约束报调度岗，本簇不自行拍板。

## 18. 本轮复核记录（2026-12-12 第八轮，基线 `3f290ed6b`，macOS / node v26.13.0）

**本批做的是审核第 3 轮（notes/review.md）的 must-fix 1、should-fix 2、nice-to-have 3，
外加把覆盖闸的 `tmp/` stray 修掉。账务语义零改动；无新增勾选（余下全是环境门或未交付的钱路）。**

- **must-fix 1 读面默认日桶走 `dayOf`**（`fd-payments/src/usage.js:381` feed 的 `report`）：
  优先级改为 显式 `day` > 快照自带 `day` > `dayOf(clock())`。旧实现退到 `utcDay`，
  跨 UTC 零点的 8 小时里 `GET /usage/:owner` 不带 `?day=` 会查昨天桶，把已追平的账读成
  `backfill-pending`。同口径也套到 feed 的 `ingest`（`usage.js:394`），直调不再落 UTC 桶。
- **should-fix 2 全账户无快照 → 探针红**（`service.js:323` / `:399`）：`lastResult` 增 `noSnapshot`；
  `attempted>0 && failed===0 && noSnapshot>=attempted` → `reason:"no-usage-snapshot"`、`ok:false`；
  探针面增 `accountsNoSnapshot`。部分 null 仍绿（有账户正常回填）。
- **nice-to-have 3 回填全失败的状态码**（`http-api.js:155`）：`failed>=attempted && attempted>0`
  → HTTP 502（body 仍是 run 的逐条结果），部分失败仍 200。
- **覆盖闸 stray**（`scripts/test-unit-shard-coverage.mjs:103`）：`tmp/` 登记进 `OTHER_LANES`
  （「scratch 探针，不入单测车道」）。`tmp/tide-verify-repro/probes.test.mjs` 是验证岗的验收探针
  （`git ls-files` 无它、不该被 CI 跑；登记它会让 3 条未交付 Scenario 把 CI 判红），
  按闸自己的口径「name its owning lane」登记为无车道，闸 7/8 → **8/8**。
- **复跑（本机真实输出）**
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage-facade.test.mjs`
    → `tests 29 / pass 29 / fail 0`（本批前 25，+4：默认桶 1、全 null 探针 1、部分 null 1、502 1）。
  - `node --test fd-payments/test/` → `tests 211 / pass 211 / fail 0`（本批前 207）。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`（§17 的 7/8 已修）。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change ... is valid`。
  - `node_modules/.bin/biome check`（5 个改动文件）→ `Checked 5 files ... No fixes applied`（仅 schema 版本告警）。
  - **审核自己的复现脚本**：`/tmp/tide-review-repro/day-bucket2.test.mjs` →
    `report day = 2026-12-12 | applied = 150 | state = matched`（审核记录里是 `2026-12-11 / 0 / backfill-pending`）；
    `/tmp/tide-review-repro/round3b-probe.test.mjs` → `C: {"ok":false,"reason":"no-usage-snapshot",
    "lastResult":{…,"noSnapshot":1}}`（审核记录里是 `ok:true, reason:null`）；`race.test.mjs` 仍绿（60/940）。
- **红绿对照（变异实验，`/tmp/fdmut8` 副本 + `lib` 邻居目录；基线 29/29 绿）**
  - M1 读面退回 `backfill.report(args)`（UTC 默认）→「默认日桶跟 dayOf」1 红。
  - M2b `lastResult` 保留 `noSnapshot` 但 reason 不判全无快照 →「全账户全 null 探针红」1 红。
  - M3 删 502 分支（退回全失败 200）→「502 / 部分 200」1 红。
- **审核 round3-probe 的 D/G 两条红不是回归**（`/tmp/d-check.mjs` 实测）：D「healthy tick」没给钱包
  充值 → `insufficient-balance` 逐条失败 → `all-accounts-failed`；充值后同路径 `ok:true`。
  G 用 `/invalid-argument/` 匹配 **message**（`PaymentsError` 只在 `code` 上），
  断言写法本身不会过。两条与本报改动无关，未改其资产。
- **仍未做（如实，不勾）**
  - **R2S2 / R5S2 / R6S1（钱路）**：`gateway/market.js:290`/`:449`、
    `gateway/packs-internal-routes.js:162` 仍直调 `adjustBalance`；生产 `settleMarket` 调用点 0。
    两条出路（接钱路 / 拆 delta）都跨 `gateway/`+`server/`+`fd-payments/` 多个子项目，且接钱路要先有
    可达的 fd-payments 部署（§8.4）——按岗位约束 ⑤（subproject-task）报调度岗，本簇不自行拍板。
    tasks 5.1 / 6.3 / 8.3 据此保持未勾。
  - 7.2 端到端（真服务+真网关）、7.3 CI、8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署：
    **BLOCKED(needs-environment)**，判据一条未被替代。

---

## 19. 第九轮：钱路迁移（2026-12-12，R2S2 / R5S2 / R6S1 收口）

**改了什么**
- `fd-payments/src/ledger-client.js`（新）：业务模块的账本端口（`/wallet`、`/debit`、
  `/market/settle`、`/market/refund`、`/market/deliver`）。没配 `PAYMENTS_BASE_URL` 即
  `degraded()`，调用响亮失败；金额一律整数「分」，端口不做第二次浮点。
- `fd-payments/src/split.js`：`settleMarket` 增 `creditUsed` —— 抵扣额从供应商**挂账应收**
  兑现后扣减（`drawFromReceivables`：FIFO、优先本成交记；键 `mkt:<id>:credit`，重放不二次兑现）；
  新增 `refundMarket` —— settle 的反向腿（买家回现金、供应商回抵扣应收并退分成、平台退抽成，
  键 `mkt:<id>:refund:*`）。守恒式：`现金 + 抵扣 = 平台抽成 + 供应商分成`。
- `fd-payments/src/{service,http-api,index}.js`：`POST /market/refund`；客户端与错误类型导出。
- `gateway/market.js`：余额闸 `payments().wallet(email)`；成交 `settleMarket`（settleId=成交行 id、
  价格转分、`supplier: vendor:<slug>`、`creditUsed` 随行）；拒付 `refundMarket`；余额不足/失败
  映射 402/502，不再 `adjustBalance`。
- `gateway/packs-internal-routes.js`：host-settle 改 `payments.debit({owner: key.deployer,
  idempotencyKey: usage_id})`；不再 `findUserByKey`/`adjustBalance`（key 只做部署存在性检查）。
- 钉子同批改：`scripts/test-market-revenue-share.mjs` 改为**真 fd-payments 服务 + loopback
  socket + 生产 `createLedgerClient`**（故障注入只模拟「账本不可达」）；`credential-boundary.test.mjs`
  的市场/host-settle 口径钉改为「只走账本端点」，新增「server/gateway/lib 零 adjustBalance」静态闸；
  `gateway-port-market.test.mjs` 6 条按账本端口重写；`scripts/test-platform-billing.mjs`
  host-settle 三条改为断言账本端口（分、owner、幂等键、下线 503）。

**验证（本机真实输出）**
- `node --test tmp/tide-verify-repro/probes.test.mjs` → `tests 15 / pass 15 / fail 0`
  （本批前 12/15：R2S2、R5S2、R6S1 红）。
- `node --test fd-payments/test/` → `tests 222 / pass 222 / fail 0`
  （新增 `ledger-client.test.mjs` 5 条；`split-conservation.test.mjs` 12 条含 4 条抵扣/拒付守恒）。
- `node --test scripts/test-market-revenue-share.mjs` → `tests 14 / pass 14 / fail 0`
  （真 socket 账本：钱包 100→80；抵扣单现金 0、供应商余额 4/挂账 7；失败挂账后重试只留一笔扣款；
  抵扣单拒付后账本供应商头寸 == 投影抵扣池）。
- `node --test scripts/test-platform-billing.mjs` → `tests 12 / pass 12 / fail 0`
  （host-settle：deployer 按分扣 60、重放不再扣、账本下线 503、多名 deployer 只扣点名者）。
- `node --test scripts/test-unit-shard-coverage.mjs` → `8/8`（新测试按目录谓词自动进道）。

**未做（如实，不勾）**：7.2（真服务+真网关）、7.3（CI）、8.1（真 Postgres）、8.2（网关联调）、
8.4（独立仓/独立部署）。6.3 只剩进程级：模块代码已零 admin 凭据、零 `adjustBalance`，
但网关进程要结算仍需 `PAYMENTS_BASE_URL`，凭据物理隔离随 §8.4。
**部署前提**：线上必须先部署 fd-payments 并配 `PAYMENTS_BASE_URL`；未配时市场购买 502
`settlement-failed`（不落第二本账），余额闸 502 `billing-unavailable`，host-settle 503。

---

## 20. 验收轮记录（2026-12-13，波次 backlog-1797102915791-1ousr4，基线 b9e19b2a5）

**本批零代码改动——做交付前的全量验收复跑。§19 第九轮的钱路迁移已在树内，本轮逐条复核，无一处回归。**

- **验收判据（任务指定）：本文件自身的勾选状态**——代码面任务全部已勾且逐条复跑通过；环境门任务保持未勾并如实标 BLOCKED（needs-environment）。
- 复跑（本机真实输出）：
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change ... is valid`，rc=0（本机 `/opt/homebrew/bin/openspec` 存在）。
  - `node --test fd-payments/test/` → `tests 222 / pass 222 / fail 0`。
  - `node --test tmp/tide-verify-repro/probes.test.mjs` → `tests 15 / pass 15 / fail 0`（15/15 Scenario 打到真判点，含 §19 收口的 R2S2/R5S2/R6S1）。
  - `node --test scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` → `tests 26 / pass 26 / fail 0`（14+12，真 fd-payments 服务 + loopback socket + 生产 `createLedgerClient`）。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`（全部测试在车道内）。
  - `node_modules/.bin/biome check fd-payments gateway/market.js gateway/packs-internal-routes.js scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` → `Checked 44 files ... No fixes applied`。
- 静态闸复查（模块侧零凭据、零 adjustBalance 直调）：`grep -rn "adjustBalance|SUB2API_ADMIN|SUB2API_MINT" server/ gateway/ lib/` → 零命中（`gateway/packs.js` 仅读 `SUB2API_MINT_GROUP_ID_ACP` 组 id，`lib/sub2api-admin.js` 是 fd-payments 唯一 importer，`lib/platform-credential-keys.js` 只是键名登记表）。5 个模块的钱路：market 走 `payments().settleMarket/wallet/refundMarket`（`gateway/market.js:290/349/455`），packs/host-settle/turn-pricing 走 `createGatewayAdmin`（fd-payments 端口），agent-runner 零调用。
- 审核最新结论：review.md（2026-12-13）三维度 **PASS**；verify-20261213-030636 唯一 block = 公开仓 CI 无绿 run（本树 diff 未推公开仓），即 7.3。
- **未勾任务（环境门，一条判据未被替代）**：
  - 6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres（唯一索引/并发/事务）、8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**。解除条件见各条目原文（CI 需推公开仓出 run；Postgres 需带库机器/CI service container；独立部署需 §8.4 抽出后跑）。

---

## 21. 本轮复核记录（2026-12-18，基线 `7ef86f8ef`，macOS / node v26.13.0）

**基线丢了两笔已交付但不在本分支祖先链上的资金安全闸**（`b2f15a6c8`、`d7ea6e72a`，
`git merge-base --is-ancestor` 两条皆 OUT）。基线 `fd-payments/src/{topup,split,errors}.js`
里 `assertIntentMatches` / `assertSettleMatches` 零命中——本轮把它们按原交付种回并复跑红绿。
不改账务语义、不改状态机；余下全是环境门，无新增勾选。

- **种回 1（收单）：`fd-payments/src/topup.js`** —— `assertIntentMatches`（:58）在两处调用
  （:80 顺序重放、:112 并发 duplicate-order 回取）。没有它时，`createIntent` 只按键查单、不核对载荷：
  换 owner 复用 `intentKey` ⇒ 调用方拿到**别人的订单与支付入口**（付款进别人钱包）；改金额/渠道 ⇒ 旧单静默返回。
  钉测 `fd-payments/test/payment-callback.test.mjs:217` / `:227`。
- **种回 2（拒付）：`fd-payments/src/split.js`** —— `assertSettleMatches`（:207）在 `refundMarket`
  事务体内（:239）先证结算腿存在且归属/数额逐条相符，不符抛 `unknown-settlement` / `refund-mismatch`。
  没有它时 `refundMarket({settleId:"GHOST", buyer:"mallory"})` 会凭空给任意账户记现金、再从平台真实余额扣走，
  各 owner 恒等式**仍然平**、无一处报警。错误码映射 `fd-payments/src/errors.js:27-28`；
  钉测 `fd-payments/test/split-conservation.test.mjs:212` / `:228`。
- **红绿对照（变异各恰红，变异在 `tmp/` 备份+还原，不落工作树）**：
  - M1 删 `topup.js` 两处 `assertIntentMatches` 调用 → payment-callback `tests 23 / pass 21 / fail 2`，两条恰红。
  - M2 guard 只去 owner 比较 → `pass 22 / fail 1`，跨 owner 那条恰红。
  - M3 删 `split.js` 的 `assertSettleMatches` 调用 → split-conservation `tests 14 / pass 12 / fail 2`。
  - M4 guard 只去 amount 比较 → `pass 13 / fail 1`，改价那条恰红。
  - 还原后复跑见下。
- **复跑（本机真实输出）**：
  - `node --test fd-payments/test/` → `tests 228 / pass 228 / fail 0`（本轮前 224，+4 钉测）。
  - `node --test tmp/tide-verify-repro/probes.test.mjs` → `tests 15 / pass 15 / fail 0`。
  - `node --test scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` → `tests 26 / pass 26 / fail 0`。
  - `node --test --test-concurrency=1 --test-timeout=60000 tmp/tide-verify-repro/e2e-real-process.mjs` → `pass 1 / fail 0`（真进程）。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `is valid`。
  - `node --check` 三个改动文件全部通过。
- **未勾（环境门，一条判据未被替代）**：6.3 进程级凭据隔离、7.2 真服务+真网关端到端、
  7.3 GitHub CI、8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
  解除条件见各条目原文。本机无 `node_modules`，`biome check` 仍判给 CI。

---

## 22. 本轮复核记录（2026-12-18 第二轮，基线 `791c3e8f6`，macOS / node v26.13.0）

**真缺口：15 条 Scenario 探针在车道外。** `tmp/tide-verify-repro/probes.test.mjs`
承载 spec 全部 15 条 Scenario 的判点（R1S1…R7S2），却被 `scripts/unit-shard.mjs`
的 `tmp/` 豁免排除在 `unitFiles()` 之外——本机实测 `unitFiles()` 里 `tmp/` 文件数
**0**。写了吧、跑过吧、CI 永远不会跑它；下一次改账务语义时这批判据会静默烂掉
（`tide-repo-discipline` ①「新测试没进车道」的原形）。

- **改动**：`tmp/tide-verify-repro/probes.test.mjs` → `fd-payments/test/scenario-probes.test.mjs`
  （`fd-payments/test` 已是 `UNIT_DIRS` 项，落进去即自动纳管，无需改车道表）。
  内容不重写：只改首行注释里的旧路径 + 注明搬家原因。`scripts/test-unit-shard-coverage.mjs`
  的 `tmp/` 豁免注释里那句「(e.g. tmp/tide-verify-repro/probes.test.mjs)」随之改成过去时，
  否则白名单注释指着一条已经不存在的文件。
- **落地判据（机械）**：`unitFiles()` 结果含 `fd-payments/test/scenario-probes.test.mjs`；
  `declaresLaneSkip` / `declaresWorkspaceOnly` 皆 false；`runnableFiles().files` 含之、
  `.skipped` 不含——四项本机实测全真。
- **红绿对照（变异在 `/tmp` 备份+还原，不落工作树）**：
  - M1 `service.js` 退款腿 `operation:"subtract"` → `"add"` ⇒ `R4S2` 恰红 1 条
    （`tests 15 / pass 14 / fail 1`）。
  - M2 `topup.js` 的 `assertIntentMatches` 条件改 `if (false)` ⇒ 支付回调两钉测恰红
    （`tests 38 / pass 36 / fail 2`，含 scenario-probes 同批）。
  - 还原后 `diff` 两个源文件与备份逐字节相同（"BOTH IDENTICAL"）。
- **复跑（本机真实输出）**：
  - `node --test fd-payments/test/` → `tests 243 / pass 243 / fail 0`（本轮前 228，+15 搬家探针）。
  - `node --test fd-payments/test/scenario-probes.test.mjs` → `tests 15 / pass 15 / fail 0`。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`。
  - `node --test scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` → `26/26`。
  - `node --test --test-concurrency=1 --test-timeout=60000 tmp/tide-verify-repro/e2e-real-process.mjs`
    → `pass 1 / fail 0`（真进程；该探针需独立进程壳，仍留 tmp/，不进车道）。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `is valid`。
  - `node_modules/.bin/biome check fd-payments/test/scenario-probes.test.mjs scripts/test-unit-shard-coverage.mjs`
    → `Checked 2 files ... No fixes applied`（`node_modules` 是指向主检出的软链，本机可用；
    搬家后的探针原本报一条 `noUnusedFunctionParameters`（`topup` 的 `gw` 形参），已删形参而非加下划线遮掩）。
- **一个与本 change 无关的既有红（如实记，不改它）**：`node scripts/test-public-snapshot-test-parity.mjs`
  → `6 pass / 1 fail`，失败点是 `scripts/test-yongyi-stories.mjs:55/69` 读 `../fd-memory/README.md`
  （仓外兄弟）。`git archive HEAD` 的**纯净基线导出**上复跑同红，证明确非本轮引入；
  按 `subproject-task` / 「不越界」纪律，不在本 change 里改别人的测试。
- **快照可达性**：`make-public-snapshot.mjs` 的 `EXCLUDE_PATHS` / `EXCLUDE_PREFIXES` /
  `EXCLUDE_GLOBS` 均无 `fd-payments` 条目，新测试随快照出货，镜像仓分片会真跑它。
  旧 `tmp/` 探针路径本就不在快照里（车道表把 `tmp/` 当 scratch），搬家不改变快照形状。
- **未勾（环境门，判据一条未被替代）**：6.3 进程级凭据隔离、7.2 真服务+真网关端到端、
  7.3 GitHub CI、8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署——全部
  **BLOCKED(needs-environment)**，解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

---

## 23. 本轮复核记录（2026-12-18 第三轮，基线 `957e53f65`，macOS / node v26.13.0）

**真缺口：§21「种回并复跑红绿」的两条断言里，有一条钉错了调用点。** 跨 owner 的
`assertIntentMatches` 有 **两处** 调用（`topup.js:80` 顺序重放、`topup.js:112` 并发
`duplicate-order` 取回分支），§21 的钉测只打到 `:80`。实测把 `:112` 那行删掉，
`fd-payments/test/` **243/243 仍全绿** —— 并发下 bob 与 alice 抢同一个 `intentKey` 时，
bob 会走进 catch 分支拿到 alice 的订单与支付入口（付款进 alice 钱包），而测试树无一处报警。
这是 `criterion-must-fire-on-real-data` 的原形：判据写了，但举不出一个会让它红的样本。

- **补钉 1（并发跨 owner）**：`fd-payments/test/payment-callback.test.mjs` 新增
  「同键并发、不同 owner 抢同一 intentKey ⇒ 只有赢家拿单，输家 idempotency-conflict」。
  `Promise.allSettled` 两路并发，断言恰好 1 fulfilled / 1 rejected(`idempotency-conflict`)、
  赢家拿到的订单 `owner` 是它自己、赢家重放仍幂等。**红绿**：删 `topup.js:112` 那行 →
  `tests 24 / pass 23 / fail 1`（恰 1 条红）；还原后 26/26。
- **补钉 2（终态不可复活）**：同文件新增 `failed` / `closed` 两个终态各一条——迟到成功回调
  必须 `order-not-payable` + `acknowledge:true`、钱包零变化、状态不前进。`topup.js:178-181`
  此前零覆盖。**红绿**：同时删 `:178` 的快路径与 `:190` 的 CAS 兜底 → 两条各恰红 1
  （`pass 24 / fail 2`）；只删 `:178` 仍全绿（`:190` 的 CAS 兜同一不变式）——如实记录，两条
  闸是同一不变式的两道门，不是冗余可删。
- **补钉 3（比率不 clamp）**：`fd-payments/test/split-conservation.test.mjs` 新增
  「分成比率越界（<0 / >1 / NaN）⇒ invalid-argument，不入账」。`money.js:58-60` 此前零覆盖。
  clamp 成 1 会让供应商分成归零、clamp 成 0 会让平台不抽成，两种「静默纠正」都错账且守恒式
  仍平。**红绿**：把 `shareOf` 的拒绝改成 clamp → `pass 14 / fail 1`（恰 1 条红）。

- **复跑（本机真实输出）**
  - `node --test fd-payments/test/` → `tests 247 / pass 247 / fail 0`（本轮前 243，+4）。
  - `node --test fd-payments/test/payment-callback.test.mjs` → `tests 26 / pass 26 / fail 0`。
  - `node --test fd-payments/test/split-conservation.test.mjs` → `tests 15 / pass 15 / fail 0`。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `is valid`。
  - `node_modules/.bin/biome check`（2 个改动文件）→ `Checked 2 files ... No fixes applied`；`node --check` 两文件通过。
  - 覆盖变化（`node --test --experimental-test-coverage fd-payments/test/`）：
    `topup.js` 行 88.62% → **93.90%**、分支 81.54% → **85.51%**；`money.js` 84.06% → **86.96%**；
    全目录行 90.66% → **91.02%**。
- **仍未勾（环境门，判据一条未被替代）**：6.3 / 7.2 / 7.3 / 8.1 / 8.2 / 8.4——全部
  **BLOCKED(needs-environment)**，解除条件见各条目原文。不改账务语义、不勾任何环境门。
- **如实记的残余（不假做）**：
  - `topup.js:153-156` `order-channel-mismatch` 当前**不可达**：`createChannels` 只注册
    `epay`，没有第二个渠道就造不出「订单渠道 ≠ 回调渠道」的真样本。等 §8.2/新渠道接入时
    再补，不写一条靠伪造 registry 的假绿。
  - `tmp/tide-verify-repro/e2e-real-process.mjs`（真进程 e2e 探针）仍不在 `unitFiles()` 里
    （车道表把 `tmp/` 当 scratch）。它需要独立 spawn 进程壳、跑 11 秒，进 CI 分片会拖慢且与
    分片并发抢端口；现在只由人工/验证岗跑。要让它成为 CI 常跑判据需单独登记一条 e2e 车道
    （属车道表改动，跨本簇白名单），记在这里不自行拍板。

---

## 24. 本轮复核记录（2026-12-18 第四轮，基线 `916cf4508`，macOS / node v26.13.0）

**真缺口：`creditUsed` 的取值域校验有代码、无用例——负抵扣会把买家的钱蒸发掉。**
`fd-payments/src/split.js:57-59`（`marketLegs`）写着 `creditUsed` 必须是 `[0, price]` 内的
整数「分」，但 `fd-payments/test/` **248 条里没有一条能让它红**（变异实测：把条件放宽成
`creditUsed > price`，全套 248/248 仍绿）。

- **后果（实测，非推演）**：`settleMarket({price: 40.00, creditUsed: -10.00})` 在无闸时
  `cash = price − creditUsed = 50.00` —— 买家被扣 50.00，账上却只有平台 12.00 + 供应商挂
  28.00，「蒸发」的 10.00 没有任何一条腿。更坏的是 `conserved` 仍为 `true`（它按同一组被污染的
  数字算），三个 owner 的对账恒等式也各平——所有自检都看不见这笔钱。
- **补钉**：`fd-payments/test/split-conservation.test.mjs` 新增「抵扣额越界（负数 / 非整数）⇒
  invalid-argument，不入账也不蒸发」——负数与 `10.5` 两条在 `settleMarket` 与 `refundMarket`
  上都必须 `invalid-argument`，且钱包/流水/供应商应收逐项不变。
- **红绿对照（变异在 `/tmp` 副本上，不碰工作树；基线 16/16 绿）**：
  - M2 条件整体放宽为 `creditUsed > price` → `tests 16 / pass 15 / fail 1`，恰红新用例。
  - M2b 只去掉「负数」半（保留 `Number.isSafeInteger`）→ 恰红 1。
  - M2c 只去掉「整数」半（保留 `< 0`）→ 恰红 1。三条变异各判红，说明新用例对两半都有区分度。
- **顺带核对、但没补钉的既有闸（如实记，不假做）**：
  - `marketLegs` 的「creditUsed>0 但无 supplier」与 `drawFromReceivables` 的
    `insufficient-balance`：删掉它们后 248 条仍绿，但**不会丢钱**——`requireOwner(null)` 与
    store 层的余额谓词各自兜住（实测各剩一条 `invalid-argument` / `insufficient-balance`）。
    属纵深防御，不是资金缺口；未为它们伪造样本。
  - `drawFromReceivables` 的 `preferRef`（拒付只兑现自家成交的应收）：删掉后 248 条仍绿，
    但影响只是「兑现哪一笔应收」，balance+pending 净头寸不变，不丢钱、不多钱。未补钉。
- **复跑（本机真实输出）**：
  - `node --test fd-payments/test/` → `tests 248 / pass 248 / fail 0`（本轮前 247，+1）。
  - `node --test fd-payments/test/split-conservation.test.mjs` → `tests 16 / pass 16 / fail 0`。
  - `node --test fd-payments/test/scenario-probes.test.mjs` → `tests 15 / pass 15 / fail 0`。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `is valid`。
  - `node_modules/.bin/biome check fd-payments/test/split-conservation.test.mjs` → `Checked 1 file ... No fixes applied`。
- **未勾（环境门，判据一条未被替代）**：6.3 进程级凭据隔离、7.2 真服务+真网关端到端、
  7.3 GitHub CI、8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署——全部
  **BLOCKED(needs-environment)**，解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

---

## 25. 本轮复核记录（2026-12-19 第五轮，基线 `e1472ed7d`，macOS / node v26.13.0）

**真缺口：凭据边界静态闸跟着 shim 走，对 facet-market 真身失明。**
`facet-market-boundary` 已把市场/功能集实现搬进 `packages/facet-market/src/{market,packs}.js`，
`gateway/market.js` 与 `gateway/packs.js` 只剩 re-export shim；但
`fd-payments/test/credential-boundary.test.mjs` 的 `MIGRATED_MODULES` 仍只列 shim 路径，
`walk()` 目录表（`server/gateway/agent-runner/lib/fd-payments`）不含 `packages/`；
`fd-payments/test/scenario-probes.test.mjs` 的 R6S1/R6S2 grep 目录同样不含 `packages/`。
R2S2 与「市场成交口径」在本轮之前已改读真身，但凭据类闸没有。

- **变异实测（在 `/tmp/tide-gate-gap` 副本上，不碰工作树）**：往
  `packages/facet-market/src/packs.js` 末尾追加
  `import { createSub2apiClient } from "../../../lib/sub2api-admin.js"` +
  `process.env.SUB2API_ADMIN_KEY` + `createSub2apiClient().adjustBalance(...)`：
  - 改前 `node --test fd-payments/test/credential-boundary.test.mjs` → **8/8 全绿**；
    `scenario-probes.test.mjs` → **15/15 全绿**。真身直连网关、持 admin 凭据，四道凭据闸一条不响
    （仅 `market.js` 因口径反向断言里 banned 含 `adjustBalance` 被部分兜住，`packs.js` 完全裸奔）。
- **补钉**：
  - `fd-payments/test/credential-boundary.test.mjs:32-33` — `MIGRATED_MODULES` 加入
    `packages/facet-market/src/{market,packs}.js`（shim 保留也扫）。
  - `fd-payments/test/credential-boundary.test.mjs:75` — importer 普查 `walk()` 加 `packages`。
  - `fd-payments/test/credential-boundary.test.mjs:151-154` — 「零 adjustBalance」普查加 `packages`。
  - `fd-payments/test/scenario-probes.test.mjs:215,223` — R6S1 / R6S2 grep 目录加 `packages/`。
- **红绿对照（同一变异副本，换上新闸）**：
  - `credential-boundary.test.mjs` → `tests 8 / pass 5 / fail 3`：迁移模块凭据闸、
    importer 普查、零 adjustBalance 三条同时判红并点名 `packages/facet-market/src/packs.js`。
  - `scenario-probes.test.mjs` → `tests 15 / pass 14 / fail 1`：R6S1 判红并打印命中行。
  - 干净工作树（本仓）→ `credential-boundary` 8/8 绿、`scenario-probes` 15/15 绿（无既有误报）。
- **复跑（本机真实输出）**：
  - `node --test fd-payments/test/` → `tests 248 / pass 248 / fail 0`（本轮未加新用例，只收紧既有闸）。
  - `node --test fd-payments/test/credential-boundary.test.mjs` → `tests 8 / pass 8 / fail 0`。
  - `node --test fd-payments/test/scenario-probes.test.mjs` → `tests 15 / pass 15 / fail 0`。
  - `node --test scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` → `tests 26 / pass 26 / fail 0`。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change 'add-payment-ledger-infrastructure' is valid`。
  - `node_modules/.bin/biome check fd-payments/test/credential-boundary.test.mjs fd-payments/test/scenario-probes.test.mjs`
    → `Checked 2 files ... No fixes applied`。
- **未勾（环境门，判据一条未被替代）**：6.3 进程级凭据隔离、7.2 真服务+真网关端到端、
  7.3 GitHub CI、8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署——全部
  **BLOCKED(needs-environment)**，解除条件见各条目原文。本轮不动账务语义、不勾任何环境门，
  §24 的残余说明（`order-channel-mismatch` 不可达、`e2e-real-process.mjs` 未进车道）继续成立。

---

## 26. 本轮复核记录（2026-12-19 第六轮，基线 `3abbbbf0f`，macOS / node v26.13.0）

**续跑复核（上一轮 timeout，0 新提交）：无代码改动，复跑全套判据并刷新真进程 e2e 证据。**
不改账务语义、不勾任何环境门。

- **复跑（本机真实输出）**：
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/` → `tests 248 / pass 248 / fail 0`
    （覆盖：行 91.02% / 分支 83.59% / 函数 93.24%）。
  - `node --test fd-payments/test/scenario-probes.test.mjs` → `tests 15 / pass 15 / fail 0`（15 条 Scenario 全命中）。
  - `node --test --test-concurrency=1 --test-timeout=60000 tmp/tide-verify-repro/e2e-real-process.mjs`
    → `tests 1 / pass 1 / fail 0`，`ALL E2E STEPS PASSED (real process + real TCP)`，
    `tmp/tide-verify-repro/.e2e/evidence.json` 刷新为 16 步（新订单 `ord_mxu49nxi_7c59dae9b9`）；
    `gateway-pushes.jsonl` 同步刷新。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`。
  - `node --test scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` → `tests 26 / pass 26 / fail 0`。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change 'add-payment-ledger-infrastructure' is valid`。
  - `./node_modules/.bin/biome check fd-payments` → `Checked 42 files in 62ms. No fixes applied.`
- **未勾（环境门，判据一条未被替代）**：6.3 进程级凭据隔离、7.2 真服务+真网关端到端、
  7.3 GitHub CI、8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署——全部
  **BLOCKED(needs-environment)**，解除条件见各条目原文。

---

## 27. 本轮复核记录（2026-12-19 第七轮，基线 `66323342c`，macOS / node v26.13.0）

**复核死 lane 留下来的复现 `tmp/tide-review-repro/cross-vendor-credit.test.mjs`：它是真的，且 `8.3` 的市场钱路迁移把「跨供应商抵扣」从可用变成失败。** 修复面越出本簇文件白名单（要动 `packages/facet-market/src/market.js`），按 persona 硬约束① / `tide-constraint-reflex` ⑤（subproject-task）停手报回调度岗。**生产代码零改动**；只修复现到能真跑、补一个变体复现、记录事实。

- **事实 1（跨供应商抵扣 → 402）**：
  - `packages/facet-market/src/market.js:269-278` `bestCreditPool(email)` 从买家绑定的**全部** vendor 中挑池最大的一池（注释原文「跨绑定 vendor 取可用最大的一池」），与 pack 的 vendor 无关；`market.js:288-298`（`attemptSettle`）只传 `supplier: row.vendorSlug ? vendor:<pack 厂家> : null` + `creditUsed: toMinor(row.creditUsd)`，**没传 `creditVendorSlug`**。
  - `fd-payments/src/split.js:163-173` 的 `creditLeg` 把抵扣记在 `owner: supplier`（= pack 厂家）头上并 `drawFromReceivables(supplier)`；`fd-payments/src/ledger-client.js:108` 的 `settleMarket` 也没有 credit 属主字段。
  - 结果：alpha 成员（alpha 有 14 美元可用池）买 beta 的 10 美元 pack → 账本去兑现 `vendor:beta` 应收 → 本单刚挂 700 分 < 需 1000 分 → `insufficient-balance` → 市场 **402**（成交行 `failed`）。旧实现（`fcc4f020a:gateway/market.js` `attemptSettle` 只对 `chargeUsd>0` 调 `adjustBalance`，抵扣只是成交记投影）同一单能成交（charge=0、credit=10）。
  - 复跑：`node --test tmp/tide-review-repro/cross-vendor-credit.test.mjs`（本轮修了死 lane 版过期布置：`/api/vendors` 现回 201；补挂原来漏掉的 `registerPackRoutes`——旧文件连布置都 404 跑不完）→ `tests 2 / pass 1 / fail 1`，失败行实值：`402 {"code":"insufficient-balance","purchase":{...,"creditVendorSlug":"alpha","vendorSlug":"beta","status":"failed"},"note 含":"账户 vendor:beta 可动用应收不足：需 1000 分，可用 700 分"}`。
- **事实 2（beta 恰有别的应收 → 不报错，静默扣错厂家，账本与投影对不上）**：`tmp/tide-review-repro/cross-vendor-drain.test.mjs` 先让 seed 买家买一单 beta（beta 挂账 1400），再走事实 1 的跨供应商抵扣 → 成交 201 settled，但打印实测：
  - `CREDIT-LEG-OWNER: vendor:beta amount: 1000`（应为 `vendor:alpha`）
  - `PROJECTION alpha.availableCreditUsd: 4 beta.availableCreditUsd: 14`
  - `LEDGER    alpha: 14 beta: 4`
  - 即 `scripts/test-market-revenue-share.mjs` 钉的恒等式「供应商账本头寸 == 投影抵扣池」在跨供应商时对两家都破：钱从 beta 的应收里扣，投影扣的却是 alpha 的池（同一成交记派生出的两本账分叉，spec「市场分成守恒」/「同源于该成交记一份计算」不成立）。
- **事实 3（无 vendor 的付费 pack + 有池买家 → 502）**：`packages/facet-market/src/packs.js:1785` 允许 creator 组发布无 vendor 署名的付费 pack（`pricing` 校验不要求 vendor，`packs.js:1861-1864`）；`market.js:269-278` 的选池不看 pack vendor → 走到 `fd-payments/src/split.js:60-62` `creditUsed > 0 && !supplier` → `invalid-argument` → 市场 **502**。`cross-vendor-drain.test.mjs` 变体三实跑：`NOVENDOR-STATUS: 502 CODE: invalid-argument NOTE: settlement failed: creditUsed > 0 但没有供应商：抵扣只能落在有收益池的成交上`。
- **为什么本轮不修 / 请调度岗裁决**：两条修法都要动不在白名单里的 `packages/facet-market/src/market.js`——
  - **A（改契约，贴合归档 spec「收益可用于平台内消费」）**：`fd-payments/src/{split,ledger-client,service,http-api}.js` 给 settle/refund 增 `creditSupplier`（缺省 = `supplier`，抵扣腿 owner/断言用 `creditSupplier`），`market.js` 传 `creditSupplier: row.creditVendorSlug ? "vendor:"+row.creditVendorSlug : null`（settle 298 行 / refund 461 行两处）。
  - **B（收窄选池）**：`market.js:269` `bestCreditPool(email, packVendorSlug)` 只认同 pack vendor 的池——只动 `market.js`，但与「可用于平台内消费」的既有措辞冲突。
  - 两条都由调度岗拍板并扩白名单；本轮不越界。
- **本轮改动（全部在白名单内 / tmp scratch）**：
  - `tmp/tide-review-repro/cross-vendor-credit.test.mjs`：修过期布置（vendor 创建 201、补 `registerPackRoutes`、删非法 `seedWallet(..., 0)`）。
  - `tmp/tide-review-repro/cross-vendor-drain.test.mjs`：新增事实 2 / 事实 3 的变体复现（真 express 路由 + 真 fd-payments 服务 + 真 ledger client）。
  - `tasks.md`：只增本节。生产代码、测试车道零改动（无新用例进 `fd-payments/test/`，248 条维持绿）。
- **复跑（本机真实输出）**：
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/` → `tests 248 / pass 248 / fail 0`
  - `node --test fd-payments/test/scenario-probes.test.mjs` → `tests 15 / pass 15 / fail 0`
  - `node --test scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` → `tests 26 / pass 26 / fail 0`
  - `node --test scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`
  - `./node_modules/.bin/biome check fd-payments` → `Checked 42 files ... No fixes applied.`
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change 'add-payment-ledger-infrastructure' is valid`
- **未勾（环境门，判据一条未被替代）**：6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，解除条件见各条目原文。
- **阻塞信号（报回调度岗）**：跨供应商抵扣口径（事实 1/2/3）——不修则「市场分成守恒 + 账本/投影同源」只在「买家抵扣池属主 == pack 的 vendor」时成立；修它必须扩白名单收 `packages/facet-market/src/market.js`（若走 A 还要收 `fd-payments/src/{split,ledger-client,service,http-api}.js`，它们本就在白名单）。

---

## 28. 本轮复核记录（2026-12-23，基线 `4113614098a`，macOS / node v26.13.0）

**修 §27 报回调度岗的跨供应商抵扣缺陷（事实 1/2/3）。** 那轮把修法 A 交回调度岗裁决；本轮白名单
补入 `packages/facet-market/src/market.js`，于是按 A 落地：**抵扣腿的属主是收益池属主，不是本单
供应商**。账务语义的其余部分未动；环境门任务一条未勾。

- **根因**：`split.js` 的抵扣腿一律 `owner: supplier`。买家是 alpha 成员、拿 alpha 的应收去买
  beta 的包时，账本去兑现 `vendor:beta` —— beta 无应收 ⇒ `insufficient-balance` ⇒ 市场 402
  （事实 1）；beta 恰有应收 ⇒ 静默从 beta 扣，而投影扣的是 alpha 的池，两家「账本头寸 == 投影池」
  同时破，各 owner 恒等式全平、无一处报警（事实 2）；无 vendor 署名的付费 pack + 有池买家 ⇒
  `creditUsed>0 && !supplier` ⇒ 502（事实 3）。

- **改动（path:line）**
  - `fd-payments/src/split.js:52` `marketLegs` 收 `creditSupplier`，`:64` `creditOwner = creditSupplier ?? supplier`，
    `:65` 闸改为「抵扣必须有归属（creditSupplier / supplier 至少一个）」——缺省仍是本单供应商，
    同供应商抵扣的老形状一个字节未变。
  - `fd-payments/src/split.js:188` settle 的抵扣腿 `owner: creditOwner`；`:203` 回显 `creditSupplier`。
  - `fd-payments/src/split.js:241` `assertSettleMatches` 的抵扣腿按 `creditSupplier ?? supplier` 核对
    归属（拒付不许把别家的应收退给本单供应商）；`:310` refund 的抵扣腿 `owner: creditOwner`；`:332` 回显。
  - `fd-payments/src/ledger-client.js:110`/`:114` settle/refund 透传 `creditSupplier`。
  - `packages/facet-market/src/market.js:291` `creditOwnerOf(row)` = `row.creditVendorSlug ? vendor:<slug> : null`；
    `:301` 结算、`:467` 拒付各传一次。
  - 测试：`fd-payments/test/split-conservation.test.mjs` +3 例（跨主体抵扣守恒 / 跨主体拒付 +
    少给 creditSupplier ⇒ `refund-mismatch` / 无归属 ⇒ `invalid-argument`）；
    `scripts/test-market-revenue-share.mjs` +1 例（真 express + 真 fd-payments 服务 + 真 ledger client：
    beta 的 10 美元包、alpha 的池，现金 0 成交、两家的「账本头寸 == 投影池」、拒付双回）；
    `fd-payments/test/gateway-port-market.test.mjs` 的 payload pin 补 `creditSupplier`（含抵扣单断言
    属主 = `vendor:acme`）。

- **红绿对照（变异在 `tmp/mut-backup` 备份+还原，还原后 `diff` 逐字节相同，备份已删）**
  - M1 删 `market.js` 结算侧的 `creditSupplier:` 一行 → `scripts/test-market-revenue-share.mjs`
    `tests 15 / pass 14 / fail 1`，恰红跨供应商那例（402 insufficient-balance）。
  - M2 `split.js` 的 `creditOwner = creditSupplier ?? supplier` 退回 `= supplier` →
    `split-conservation` `tests 19 / pass 17 / fail 2`，两条跨主体用例恰红。
  - M3 `assertSettleMatches` 的抵扣腿退回 `owner: supplier` → `tests 19 / pass 18 / fail 1`，
    恰红「少给 creditSupplier ⇒ refund-mismatch」。

- **复跑（本机真实输出）**
  - `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` → `tests 249 / pass 249 / fail 0`。
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/split-conservation.test.mjs` → `tests 19 / pass 19 / fail 0`（本批前 16）。
  - `node --test fd-payments/test/gateway-port-market.test.mjs` → `tests 6 / pass 6 / fail 0`。
  - `node --test scripts/test-market-revenue-share.mjs` → `tests 15 / pass 15 / fail 0`（本批前 14）。
  - `node --test scripts/test-platform-billing.mjs fd-payments/test/{ledger-client,scenario-probes,credential-boundary}.test.mjs` → `tests 40 / pass 40 / fail 0`。
  - `node --test packages/facet-market/src/market.test.mjs` → `tests 5 / pass 5 / fail 0`。
  - `node --test --test-concurrency=1 --test-timeout=60000 tmp/tide-verify-repro/e2e-real-process.mjs` → `pass 1 / fail 0`，`ALL E2E STEPS PASSED (real process + real TCP)`（16 步，evidence 已刷新）。
  - `node --test tmp/tide-review-repro/cross-vendor-credit.test.mjs` → `2/2`（上一轮 1/2）；`cross-vendor-drain.test.mjs` → `3/3`（事实 3 的用例改判 201 并改标题）。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`。
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change ... is valid`。
  - `./node_modules/.bin/biome check`（6 个改动文件）→ `Checked 6 files ... No fixes applied`。

- **未勾（环境门，判据一条未被替代）**：6.3 进程级凭据隔离、7.2 真服务+真网关端到端、
  7.3 GitHub CI、8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署——全部
  **BLOCKED(needs-environment)**，解除条件见各条目原文。
- **残余（如实记，不假装）**：`creditUsed > 0 && !creditOwner` 这条闸在**生产调用面已不可达**
  （market.js 恒传 one of 两者），它只在「直接调账本端点且两边都不给」时响；保它是为了让账本
  自己的契约完整，不是为了兜住某个已知调用方。
  §27 的 `cross-vendor-*.test.mjs` 仍在 `tmp/`（不进 CI 车道），真判据已搬进
  `fd-payments/test/split-conservation.test.mjs` 与 `scripts/test-market-revenue-share.mjs` 两条车道。

---

## 29. 本轮复核记录（2026-12-23 第二轮，基线 `a5f80d263a`，macOS / node v26.13.0）

**修 §28 引入的抵扣腿幂等旁路，并顺带堵掉两条同源的「成交记重放换形状」漏洞。**
三处漏洞同一根因：`settleMarket` 原来只靠「每条腿各自的幂等键」判重放，而成交记的
身份是**四条腿的整组形状**（哪几条存在、每条腿的属主与数额）。逐腿判重放对
「某条腿消失/新出现」的情形无感。三处都先写负例证明会红，再改根因。

### 29.1 抵扣腿旁路（tasks 1.2 的同一纪律）

§28 把抵扣腿属主从 `supplier` 改成 `creditSupplier ?? supplier` 后，属主由调用方
参数决定；而 `drawFromReceivables` 在幂等键命中时**先返回旧行**，没经过 `samePosting`。
同一成交记 `settleId` 换一个 `creditSupplier` 重放：旧代码返回 200，
`replay.creditSupplier === "gamma"` 而 `replay.creditLeg.entry.owner === "alpha"`
（`replayed:true`），`gamma` 账本 0 行、`alpha` 的 `mkt:P2:credit` 原封不动——响应说钱
从 gamma 扣、账本说从 alpha 扣，两笔钱静默合成一笔，各 owner 恒等式却仍全平
（`ledger.js:12` 明令禁止的形态）。

- 改动：`fd-payments/src/split.js:23` 引入与两个 store 实现同一份
  `store/posting.js#samePosting`（不另写第二套身份定义）；`:86`–`:91`
  （`drawFromReceivables` 命中幂等键处）改为身份相同才按旧行返回，不同则抛
  `idempotency-conflict`（错误带账本旧属主/旧金额）。
- 负例：`fd-payments/test/split-conservation.test.mjs:370`。
- 红绿：修复前 `tests 20 / pass 19 / fail 1`（`Missing expected rejection`）；
  修复后单文件 `pass 24 / fail 0`。

### 29.2 成交记重放换「现金/抵扣拆分」

首单全额抵扣（`cash=0`，没有 `mkt:<id>:charge` 行），重放改成 `creditUsed=0`：
现金腿是新键、平台/供应商腿逐列相同、抵扣腿整条消失。逐腿判重放三处都不冲突，
于是返回一份**从未真实发生的成交**（响应说买家付了全价现金，账本仍是抵扣成交）。
实测：`service.settleMarket` 返回成功，不是拒绝。

- 改动：`fd-payments/src/split.js:146`（`settleMarket`）在结算事务内先取成交记级
  owner 锁（`:172`，`tx.lockOwner("market:<id>")`，Postgres = `pg_advisory_xact_lock`，
  防两个并发「首结算」各看到「还没有腿」）；`:173` 调 `assertSettlementIdentity`
  （`:299`）——对四条结算腿键（`charge` / `platform` / `supplier` / `credit`，`:334`）
  做**对称**比对：账本有而本次不该有、本次该有而账本没有、属主或金额不同，三者任一即
  `idempotency-conflict`。锁与身份检查都在同一事务内，跨进程也成立。
- 负例：`fd-payments/test/split-conservation.test.mjs:410`。
- 红绿：修复前 `Missing expected rejection`；修复后该例转绿（当时单文件 `pass 22 / fail 0`，
  现基线 `pass 24 / fail 0`）。

### 29.3 成交记重放换买家

同一 `settleId`、不同 `buyer`：现金腿键相同但属主变了。若身份检查只看「本次要产生的
腿是否存在」，会漏掉原买家那条腿而静默放行——所以 29.2 的检查改成对四条腿键做对称
比对（键存在且属主/金额一致才算同一笔），并补了这条负例把语义钉住。

- 负例：`fd-payments/test/split-conservation.test.mjs:450`。
- 退款侧**无**同类漏洞：`assertSettleMatches` 先按结算腿逐条证真，缺现金腿或
  缺抵扣腿的退款重放都会被 `unknown-settlement` 挡下（两个方向都实测过），
  用例钉在 `:471`，防止以后把它改成「只看本次要退的腿」而退化。

### 29.4 未发生抵扣却回显抵扣属主（噪声）

`creditUsed=0` 时调用方仍可能传 `creditSupplier`（market.js 的 `creditOwnerOf(row)`
对无抵扣行返回 null，但直接调账本端点的调用方可以传任意值）。旧代码无论有没有抵扣腿
都回显 `creditSupplier`，读面会像是动过那家的收益池——响应必须只说发生过的钱。

- 改动：`fd-payments/src/split.js:67` `creditOwner` 改为
  `creditUsed > 0 ? (creditSupplier ?? supplier) : null`（没有抵扣腿就没有抵扣属主；
  同供应商抵扣、跨主体抵扣的老形状都不变）。
- 负例：`fd-payments/test/split-conservation.test.mjs:339`（settle 与 refund 两侧都断言
  `creditSupplier === null`、`creditLeg.entry === null`）。
- 红绿：修复前 `tests 24 / pass 23 / fail 1`；修复后 `pass 24 / fail 0`。

### 29.5 复跑（本机真实输出）

- `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/split-conservation.test.mjs`
  → `tests 24 / pass 24 / fail 0`（本批前 16）。
- `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/`
  → `tests 254 / pass 254 / fail 0`。
- `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-market-revenue-share.mjs fd-payments/test/gateway-port-market.test.mjs fd-payments/test/ledger-client.test.mjs scripts/test-platform-billing.mjs fd-payments/test/credential-boundary.test.mjs fd-payments/test/scenario-probes.test.mjs packages/facet-market/src/market.test.mjs`
  → `tests 66 / pass 66 / fail 0`（含跨供应商抵扣真服务例）。
- 并行跑「`fd-payments/test/` 全量 + 上述 66 条」时，`scripts/test-market-revenue-share.mjs` 的
  「装前闸」曾红一次（`6919ms`，同文件单独跑 `758ms` 全绿、两条串行跑 `1301ms` 全绿）——
  8GB 机器上两条重套件并行抢资源的抖动，不是产品缺陷；引用其绿值时以串行/单独跑为准。
- `node --test --test-concurrency=1 --test-timeout=60000 tmp/tide-verify-repro/e2e-real-process.mjs`
  → `pass 1 / fail 0`，`ALL E2E STEPS PASSED (real process + real TCP)`（16 步，evidence 已刷新）。
- `node --test tmp/tide-review-repro/cross-vendor-credit.test.mjs tmp/tide-review-repro/cross-vendor-drain.test.mjs`
  → `tests 5 / pass 5 / fail 0`（§27 的两份复现仍绿）。
- `node scripts/test-unit-shard-coverage.mjs` → `pass 8 / fail 0`。
- `./node_modules/.bin/biome check fd-payments/src/split.js fd-payments/test/split-conservation.test.mjs`
  → `Checked 2 files ... No fixes applied.`
- `openspec validate add-payment-ledger-infrastructure --strict` → `Change 'add-payment-ledger-infrastructure' is valid`。

### 29.6 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
解除条件见各条目原文。

### 29.7 残余（如实记，不假装）

- 29.2/29.3 的成交记身份检查覆盖的是**结算**；退款的身份由 `assertSettleMatches`
  对**已落库的结算腿**逐条证真，两种机制不共用同一段代码，但判据是同一条
  「退的必须与当初落的一致」。若将来结算腿形状变化（例如新增第五类腿），两处都要改。
- 29.2 的 owner 锁在内存实现里是空操作（内存事务本身全局串行），生产靠
  `pg_advisory_xact_lock`；并发两笔「首结算」的真判据只能在真 Postgres 上跑，
  归 §8.1 的环境门，本机未验。
- `creditUsed > 0 && !creditOwner` 闸仍如 §28 所述保持（账本契约完整性）。

---

## 30. 本轮复核记录（2026-12-23 第三轮，基线 `7c0d4e8a38`，macOS / node v26.13.0）

**本批做的是「§29 三条新闸的区分力体检」：全量判据复跑 + 四处变异实验。**
账务语义零改动；唯一落地的生产改动是 `split.js` 两处**注释**——把「这道闸在当前腿形状下
没有用例能区分它」的事实写在闸旁边（而不是让下一个人以为它有覆盖）。环境门任务一条未勾。

### 30.1 判据复跑（本机真实输出）

| 命令 | 结果 |
|---|---|
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid`，rc=0 |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 254 / pass 254 / fail 0` |
| `node --test fd-payments/test/scenario-probes.test.mjs` | `tests 15 / pass 15 / fail 0`（15 条 Scenario 全命中，与 `spec.md` 的 15 个 `#### Scenario` 一一对应） |
| `node --test --test-concurrency=1 scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` | `tests 27 / pass 27 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=90000 tmp/tide-verify-repro/e2e-real-process.mjs` | `pass 1 / fail 0`（真进程 + 真 TCP，16 步） |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `./node_modules/.bin/biome check fd-payments/src/split.js` | `Checked 1 file in 10ms. No fixes applied.` |

覆盖率（`--experimental-test-coverage`，仅记录不设闸）：`split.js` 行 96.08% / 分支 92.31%、
`postgres.js` 行 100% / 分支 92.00%、`http-api.js` 行 98.97%、`service.js` 行 98.75%、
`ledger.js` 行 90.91%、`topup.js` 行 93.90%。

静态面复查（与 §20/§29 同口径，本轮重跑）：`grep -rn "adjustBalance" server/ gateway/
packages/facet-market/src/ lib/`（排除 `lib/sub2api-admin.js`）→ **零命中**；
`assertIntentMatches` 两处调用（`topup.js:58/80/112`）、`assertSettleMatches`（`split.js:262`）、
`creditSupplier` 通路（`ledger-client.js:110/114` → `market.js:301/467`）均在位。

### 30.2 变异实验（`/tmp/fdmut30` 副本 + `lib` 软链；基线 `split-conservation` 24/24 绿）

| 变异 | 结果 | 判读 |
|---|---|---|
| **M1** `drawFromReceivables` 的 `samePosting` 身份比对改 `if (false)` | `tests 24 / pass 24 / fail 0` | **无用例区分** |
| **M2** `creditOwner` 改成 `supplier \|\| creditSupplier`（回退 §28 的属主优先级） | `tests 24 / pass 21 / fail 3` | 三条用例恰红，§28/§29.4 的属主语义被钉住 |
| **M3** 删掉 `assertSettlementIdentity` 的「多出本次不该有的腿」半段 | `tests 24 / pass 24 / fail 0` | **无用例区分** |
| **M4** `assertSettlementIdentity` 整段提前返回 | `tests 249 / pass 238 / fail 11` | 身份闸整体被 11 条用例钉住 |

M1 / M3 判绿不是「闸写错了」，是**两道闸的次序**决定的：

- **M1**：`settleMarket` 在事务里先跑 `assertSettlementIdentity`（成交记级四条腿对称比对），
  它已经把 credit 腿的属主/金额跟本次参数比过一遍；换 `creditSupplier` 的重放先被它拦下，
  `drawFromReceivables` 的 `samePosting` 在那条路径上是第二道门。契约上仍必须留它：
  `drawFromReceivables` 服务所有抵扣/兑现调用方（含 `refundMarket` 的供应商腿与将来直调），
  正确性不能依赖「调用方先跑过什么闸」。
- **M3**：`cash = price − creditUsed` ⇒ 任何 `creditUsed` 变化都同时改动 charge 腿的
  存在性或金额，先被 expected 循环拦下。这半段在当前四腿形状下**打不出来**，是留给
  「以后新增第五类腿」的网（§29.7 已记这条耦合）。

已把这两条事实写成代码注释（`split.js:93-101` 与 `split.js:329-334` 上方），
免得下一轮把「删掉仍全绿」误读成「可以删」。

### 30.3 未勾（环境门 / follow-up，判据一条未被替代）

- **6.3** 进程级凭据隔离：代码面零 `adjustBalance`、零 `SUB2API_*` 解析（除 `fd-payments/src/gateway-admin.js`），
  但网关进程要结算仍须配 `PAYMENTS_BASE_URL` 与账号键 → 凭据物理上仍在别的进程里。
  **BLOCKED(needs-environment)**：需 §8.4 的独立部署（或把 5 个模块的钱路整体改调账本端点）。
- **7.2** 真服务 + 真网关端到端：本机只有 `fd-payments` 与 spy 契约网关，无 sub2api、无真实
  usage 事件。**BLOCKED(needs-environment)**：需真网关联调环境（§8.2）。
- **7.3** GitHub CI：本批按纪律不提交、不推 CI。**BLOCKED(needs-environment)**：需推公开仓出 run，
  `unit` 分片 + `biome check` + 覆盖率收口三条全绿才勾。
- **8.1** 真 Postgres：适配器代码与假驱动 27 例已交付；「同键并发 INSERT 只赢一次 / 回滚不留半笔 /
  唯一索引真实存在」只能真库验。**BLOCKED(needs-environment)**：需带 Postgres 的机器或 CI service container。
- **8.2** 网关接线（真实 epay 商户联调、usage 真事件）：**BLOCKED(needs-environment)**，同 7.2。
- **8.4** 独立仓 / 独立 DB / 独立部署：**BLOCKED(needs-environment)**，需抽仓 + 独立部署环境，
  7.2 / 7.3 在抽取后跑。

### 30.4 残余（如实记，不假装）

- M1 / M3 覆盖不到的半段是本轮**新发现**、也已就地写明；仍不打算为它们伪造用例
  （构造一个「四腿全对但多一条腿」的账本状态只能手写流水，不是真实形状，
  违反 `criterion-must-fire-on-real-data`）。
- `tmp/tide-verify-repro/e2e-real-process.mjs` 仍不在 `unitFiles()`（`tmp/` 是 scratch 车道），
  只由人工/验证岗跑；要进 CI 需单独登记一条 e2e 车道（车道表改动跨本簇白名单，不自作主张）。
- `topup.js:153-156` 的 `order-channel-mismatch` 依旧不可达（只注册了 epay 一个渠道），
  归 §8.2 新渠道接入时补。

---

## 31. 本轮复核记录（2026-12-23 第四轮，基线 `feaae5b84`，macOS / node v26.13.0）

**真缺口：额度桥挂账行的幂等身份不含「额度去向」，重放换 `gatewayUserId` 会静默推给旧账号。**
§29 修的是成交记「重放换形状」；这条是同一纪律在额度桥上的残留：`createPendingQuota`
的键复用判定只比 `owner / amount / operation / ledger_key`，`gateway_user_id` 不在身份里。
于是「首推失败 → 改账号重放」返回 `replayed:true`、响应里是本次参数，额度却照旧推到
第一次落库的账号：调用方以为钱到了新账号，旧账号拿了额度，账本与网关去向分叉，而
每个 owner 的恒等式全平，没有一处会报警。

- **复现（`tmp/tide-review-repro/gw-user-drift.test.mjs`，基线 HEAD 上真红）**：
  `deposit(gatewayUserId:42)` 桥失败挂账 → 重放 `gatewayUserId:43` →
  `pushed users: [42, 42]`，第二次推送仍指向 42，响应 `replayed:true`。
- **改动（path:line）**
  - `fd-payments/src/store/posting.js:76` `sameQuotaIntent` —— 挂账行幂等身份：owner / amount /
    operation / ledger_key / `gateway_user_id`（`null` 与具体 userId 视为不同身份）。
  - `fd-payments/src/store/memory.js:240`、`fd-payments/src/store/postgres.js:465` 两处冲突判定
    改引同一份 `sameQuotaIntent`——「什么叫同一笔额度」只有一个答案，与 `samePosting` 同一纪律。
  - 测试：`fd-payments/test/quota-bridge.test.mjs` +2 例（deposit 挂账后换账号 / 已交付后换账号都
    必须 `idempotency-conflict`，网关零二次推送，账本不多记、不多挂；refund 反向腿同一纪律）；
    `fd-payments/test/postgres-store.test.mjs` 的挂账幂等用例补「换 gateway_user_id ⇒ 冲突」与
    「null → 具体账号 ⇒ 冲突」两条。
- **红绿对照（`/tmp/fd-redctl` 副本，只把三个 store 文件换回基线 `HEAD`，工作树未动）**
  - `node --test fd-payments/test/quota-bridge.test.mjs` → `tests 11 / pass 9 / fail 2`
    （恰红两条新用例：`deposit 重放换 gatewayUserId`、`refund 重放换 gatewayUserId`）。
  - `node --test fd-payments/test/postgres-store.test.mjs` → `tests 28 / pass 27 / fail 1`
    （恰红 `createPendingQuota` 幂等用例）。还原后两个文件 11/11、28/28 全绿。
- **复跑（本机真实输出，修复后）**
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/quota-bridge.test.mjs` → `tests 11 / pass 11 / fail 0`。
  - `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/postgres-store.test.mjs` → `tests 28 / pass 28 / fail 0`。
  - `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` → `tests 260 / pass 260 / fail 0`（本批前 258）。
  - `node --test fd-payments/test/scenario-probes.test.mjs` → `tests 15 / pass 15 / fail 0`。
  - `node --test scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` → `tests 27 / pass 27 / fail 0`。
  - `node --test --test-concurrency=1 --test-timeout=120000 tmp/tide-verify-repro/e2e-real-process.mjs` → `pass 1 / fail 0`（真进程 + 真 TCP，16 步）。
  - `node scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`。
  - `./node_modules/.bin/biome check`（5 个改动文件）→ `Checked 5 files in 239ms. No fixes applied.`
  - `openspec validate add-payment-ledger-infrastructure --strict` → `Change 'add-payment-ledger-infrastructure' is valid`。
- **残余（如实记）**：`gatewayUserId=null` 的挂账行后续若补解析出账号，必须用新挂账键或先
  显式改行——本仓目前没有任何自动「补解析」路径（`updatePendingQuota` 可改 `gateway_user_id`，
  但改完再重放同键会与已改行一致而通过）。这条闸只保证「同一键不会把额度改推给另一账号」；
  「null 行何时补账号」仍属 §8.2 的 owner→userId 解析接线。
- **未勾（环境门，判据一条未被替代）**：6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、
  8.1 真 Postgres、8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
  解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

---

## 32. 本轮复核记录（2026-12-23 第五轮，基线 `b80593c48b`，macOS / node v26.13.0）

**补记上一轮（`b80593c48b`）的半分边界修复证据。** 该提交把市场成交记的抽成/分成改成
「整数分 × 比率再四舍五入」，与新用例 `scripts/test-market-revenue-share.mjs`
「半分边界：成交记的分成与账本腿同源（13.45 × 30% = 404/941 分）」同批落地；但当时的
记录没有写进本文件，用例注释里的 `tasks §32` 指向一个不存在的节。本轮只补台账与证据，
**生产代码零改动、无新增勾选**。

### 32.1 根因（两处计算、两个口径）

- 成交记投影（`packages/facet-market/src/market.js:287-294` 的 `splitFor`）原按 **USD 浮点**
  `round2(price × shareRate)` 算平台抽成，再把余数当供应商分成；
- 账本腿（`fd-payments/src/split.js` 的 `marketLegs` → `money.js#shareOf`）按 **整数分**
  `Math.round(totalMinor × rate)` 算。两者在半分边界不一致：13.45 美元 × 30%，
  浮点给 403 分、账本给 404 分。
- 后果不是「显示差一分」：成交记里的 `vendorEarnedUsd` 是抵扣池投影的来源，供应商实际
  挂账在账本是 941 分、投影却是 942 分；买家拿池子抵扣时会按不存在的 1 分消费，
  「供应商账本头寸 == 投影池」这条恒等式从成交那一刻就破了。

### 32.2 修复（`b80593c48b`，两文件）

- `packages/facet-market/src/market.js:284-295`：`splitFor` 改为先在整数分上算
  `platformMinor = Math.round(priceMinor × shareRate)`，`vendorEarned` 取
  `priceMinor − platformMinor`，再回写 USD 字段——与账本腿**同一份计算**。
- `scripts/test-market-revenue-share.mjs:470-497`：新增真 loopback 用例（真 fd-payments 服务 +
  真 `createLedgerClient` + 真 express 市场路由），断言成交记抽成/分成、账本
  `mkt:<id>:platform` / `mkt:<id>:supplier` 两条腿、供应商收益投影四者逐分相等。

### 32.3 红绿对照（`/tmp/fdmut32`：`git archive b80593c4` 后只把
`packages/facet-market/src/market.js` 换回 `b80593c4^`，工作树未动）

- 旧代码：`node --test --test-concurrency=1 --test-timeout=120000 scripts/test-market-revenue-share.mjs`
  → `tests 16 / pass 15 / fail 1`，失败行
  `AssertionError: 成交记抽成必须等于账本抽成腿 / 403 !== 404`（恰红新用例）。
- 交付代码（本工作树）：同命令 → `tests 16 / pass 16 / fail 0`。

### 32.4 复跑（本机真实输出，2026-12-23）

| 命令 | 结果 |
|---|---|
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` | `tests 28 / pass 28 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 packages/facet-market/src/market.test.mjs` | `tests 5 / pass 5 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 260 / pass 260 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/scenario-probes.test.mjs` | `tests 15 / pass 15 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-turn-pricing.mjs` | `tests 7 / pass 7 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-sub2api-usage.mjs` | `tests 11 / pass 11 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-task-cost-stamper.mjs` | `tests 9 / pass 9 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-agent-serving.mjs` | `tests 79 / pass 79 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 tmp/tide-verify-repro/e2e-real-process.mjs` | `tests 1 / pass 1 / fail 0`（真进程 + 真 TCP，16 步；跑后已把 evidence 产物还原） |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid` |
| `./node_modules/.bin/biome check fd-payments packages/facet-market/src/market.js scripts/test-market-revenue-share.mjs` | `Checked 43 files ... No fixes applied.` |

### 32.5 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

---

## 33. 本轮复核记录（2026-12-23 第六轮，基线 `6f6df490ba`，macOS / node v26.13.0）

**修「同一条回填事实，探针判红、HTTP 判绿」的口径分叉。** 账务语义零改动；
环境门一条未勾。

### 33.1 根因

`POST /usage/backfill` 只看 `attempted > 0 && failed >= attempted`；而
`GET /usage/drain` 的 `usageDrainStatus()` 还把「全账户在网关侧都查不到
（`noSnapshot >= attempted`）」判红（`reason=no-usage-snapshot`）。同一份
`run()` 结果因此有两种口径：账户在网关侧被删/重建后，每轮 `recorded=0`、
`failed=0`，探针红着，而只判状态码的脚本读到 200 并记「回填成功」——网关
照扣、账本永远少记，没有任何告警。这正是审核 round 3 should-fix 2 的另一半。

### 33.2 改动（path:line）

- `fd-payments/src/usage.js:51` `backfillHealth(result)` —— **唯一**账户级
  判定口：`all-accounts-failed` / `no-usage-snapshot` / 健康三态；零账户与
  缺字段不猜红（循环形态与坏入参分别由别处判）。
- `fd-payments/src/service.js:412` 探针改引同一函数（删掉本地两份布尔式）。
- `fd-payments/src/http-api.js:171` 回填状态码改引同一函数：不健康 → 502，
  body 原样保留逐条原因。
- `fd-payments/src/index.js:8` 导出 `backfillHealth`（对外只有一份判定）。
- 测试：
  - `fd-payments/test/usage.test.mjs` +1 例：纯函数五组输入（全失败 / 全无
    快照 / 部分无快照 / 全正常 / 空结果）。
  - `fd-payments/test/usage-facade.test.mjs` +1 例：真 HTTP 语义——全 null
    快照 → 502 且 `noSnapshot` 计数在 body；一正一空 → 200（只有全量停摆才红）。

### 33.3 红绿对照

把 `http-api.js` 的回填判定换回基线单条件、其余不动（副本 `/tmp/fdctl33`，
工作树未动）：

- `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage-facade.test.mjs`
  → `tests 32 / pass 31 / fail 1`，恰红
  `POST /usage/backfill 全账户在网关查不到（快照全 null）→ 502：与探针同一口径`。

工作树（修复后）同命令 → `tests 32 / pass 32 / fail 0`。

### 33.4 复跑（本机真实输出）

| 命令 | 结果 |
|---|---|
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage.test.mjs fd-payments/test/usage-facade.test.mjs` | `tests 58 / pass 58 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 266 / pass 266 / fail 0` |
| `node --test fd-payments/test/scenario-probes.test.mjs` | `tests 15 / pass 15 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` | `tests 28 / pass 28 / fail 0` |
| `node --test --test-concurrency=1 scripts/test-turn-pricing.mjs` | `tests 7 / pass 7 / fail 0` |
| `node --test --test-concurrency=1 scripts/test-sub2api-usage.mjs` | `tests 11 / pass 11 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 tmp/tide-verify-repro/e2e-real-process.mjs` | `pass 1 / fail 0`（真进程 + 真 TCP，16 步；evidence 产物跑后已还原） |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `./node_modules/.bin/biome check fd-payments/src fd-payments/test` | `Checked 40 files ... No fixes applied.` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid` |

### 33.5 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

---

## 34. 本轮复核记录（2026-12-23 第七轮，基线 `81f1bfa953`，macOS / node v26.13.0）

**修 `server.js` 的请求体悬挂：客户端在 body 发完前断开时，处理 promise 永不复位。**
账务语义零改动；环境门一条未勾。

### 34.1 根因（真 TCP 复现前先看清代码路径）

`fd-payments/src/server.js:14` 的 `readBody` 只监听 `data` / `end` / `error` 三件事。
客户端在上传中途关页 / 断网时，Node 只发 `close`（`end` 永远不会来）——promise
既不 resolve 也不 reject，闭包里的 `chunks` 常驻。每个中断的上传泄漏一份，
未认证的请求就能把账本进程的堆慢慢吃满。这与 2026-12-23 已修的「畸形
request-target 打死进程」是同一类事故（未认证输入 → 进程级后果），只是那一次
炸在 URL 解析、这次漏在 body 读取。

### 34.2 改动（path:line）

- `fd-payments/src/server.js:14` `readBody` 改成 `export`（判定体可单测，不再只能起真 socket）。
- `fd-payments/src/server.js:47` 补 `req.on("close")`：只在**还没收到 `end`**
  （`req.complete !== true`）时 `settle(reject, invalid-argument)`；正常读完 body
  后 Node 也会发 `close`，靠 `req.complete` 区分，不把成功结果改判失败。
- `fd-payments/test/server-body.test.mjs`（新，4 例，进 `fd-payments/test/` 车道）：
  ① 中途断开 ⇒ 立即拒绝且错误码可读；② 正常读完再 close ⇒ 仍返回已解析对象；
  ③ 超限先判 `payload-too-large`、之后的 close 不改判；④ 真 `node:http` socket
  发一半就 destroy ⇒ 服务进程仍活、下一笔 `GET /health` 照常 200。

### 34.3 红绿对照（副本 `tmp/tide-implement-repro/redctl/`，工作树未动）

把副本里的 `server.js` 换回 `HEAD` 版本、只加一行 `export`（否则测试连 import
都跑不起来，红在「模块形状」而不是「行为」）：

- 旧实现：`node --test tmp/tide-implement-repro/redctl/fd-payments/test/server-body.test.mjs`
  → `pass 3 / cancelled 1`，`✖ 客户端在请求体发送完成前断开 ⇒ readBody 立即拒绝，不悬挂
  (test timed out after 2000ms)`——悬挂是真的（2000ms 是被测行为触发的超时，不是慢）。
- 交付代码（工作树）：同 4 例 → `pass 4 / fail 0`。

### 34.4 复跑（本机真实输出）

| 命令 | 结果 |
|---|---|
| `node --test fd-payments/test/server-body.test.mjs` | `tests 4 / pass 4 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 270 / pass 270 / fail 0`（本批前 266） |
| `node --test --test-concurrency=1 --test-timeout=120000 tmp/tide-verify-repro/e2e-real-process.mjs` | `pass 1 / fail 0`（真进程 + 真 TCP，16 步，evidence 已刷新） |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0`（新测试文件按目录规则自动入车道，未改 `scripts/unit-shard.mjs`） |
| `./node_modules/.bin/biome check fd-payments/src/server.js fd-payments/test/server-body.test.mjs` | `Checked 2 files in 53ms. No fixes applied.` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid` |

### 34.5 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

### 34.6 残余（如实记，不假装）

- `close` 分支只处理「请求体尚未读完」的断开。响应侧写失败（客户端在 `writeHead`
  之后断开）仍由 `res.end()` 自身的 error 事件吞掉，不起服务退出——那一半没有
  用户可见后果（钱已经记完），本轮不为它加测试。
- 单机测试证的仍是「处理函数会复位」，不代表网关侧有连接级超时守卫；生产
  反向代理的 `client_body_timeout` 归 §8.4 部署配置，不在本 change。

---

## 35. 本轮复核记录（2026-12-23 第八轮，基线 `6999144fb627f12ab947fbb7d4298e0d086108ad`，macOS / node v26.13.0）

**修「一半账户读失败、一半账户在网关侧消失」时回填健康度假绿。** 账务语义零改动；
环境门一条未勾。

### 35.1 根因（唯一判定口里的一处前置条件错误）

`usage.js#backfillHealth` 是排水探针（`service.usageDrainStatus`）与
`POST /usage/backfill` 共用的**唯一**判定口。旧实现两条判红条件：

- `failed >= attempted` → `all-accounts-failed`
- `failed === 0 && noSnapshot >= attempted` → `no-usage-snapshot`

第二条要求 `failed === 0`。于是「N 个账户里 a 个读端抛错、b 个网关侧查不到、
a+b = N」（例如 1 失败 + 1 缺席 / attempted 2）既不满足第一条（`failed < attempted`），
也不满足第二条（`failed !== 0`）→ `ok:true, reason:null`。事实是**没有一个账户
产出可用快照**，每轮 `recorded=0`，网关照扣、账本永远少记，而探针和只判状态码的
脚本一起显示健康。

### 35.2 复现（本轮开工时，工作树 = 基线未改，`node --test /tmp/tide-ledger-repro/mixed-stall.test.mjs`）

```
health: {"ok":true,"reason":null}
true !== false
  ✖ mixed stall: one read failure + one gateway-missing account must be red
```

即 `{attempted:2, recorded:0, skipped:2, failed:1, noNewUsage:0, noSnapshot:1}` 被判绿。

### 35.3 修复（path:line，只有一个函数）

- `fd-payments/src/usage.js:65` `backfillHealth` —— 判红口径改成「没有一个账户
  产出可用快照」：`attempted > 0 && failed + noSnapshot >= attempted`。
  - 两类结果的捕获取态互斥（一条结果要么带 `code`（读端/账本抛错），要么
    `reason:"no-usage-snapshot"`，不会同时出现），所以 `failed + noSnapshot`
    就是「没产出快照的账户数」，不会重复计数。
  - 保持向后兼容的两个旧 reason：`failed === 0` 时仍报 `no-usage-snapshot`；
    `failed >= attempted` 时仍先命中 `all-accounts-failed`（该分支保留在前，语义不变）。
  - 混合停摆单独给 `reason:"all-accounts-stalled"`：告警读者能区分「全挂」「全漂移」
    与「两类混合、一个都没成」，而不是被折叠成其中一个。
  - 部分停摆仍绿：`failed + noSnapshot < attempted`（至少一个账户真产出快照）→
    `ok:true`——与「部分账户失败/查不到不阻断」的既有语义一致。
- 文档：`fd-payments/src/service.js:392` 探针注释补上 `all-accounts-stalled`；
  `fd-payments/src/usage.js:59` 判定口注释写明「口径是没产出快照，不是全被同一类原因命中」。

### 35.4 测试（新增 3 例，全部进既有车道文件，未动 `scripts/unit-shard.mjs`）

- `fd-payments/test/usage.test.mjs:43` 纯函数：新增混合停摆 `{failed:1,noSnapshot:1}`
  → `all-accounts-stalled`；新增 `{failed:1,noSnapshot:0}`（部分失败）仍绿。
- `fd-payments/test/usage-facade.test.mjs:416` 探针：真 `startUsageDrain({autostart:false})`
  + 真 `tick()`，账户 A 读端抛错、账户 B 网关返回 null ⇒ `recorded 0`、`failed 1`、
  `noSnapshot 1`、`status.ok false`、`reason all-accounts-stalled`。
- `fd-payments/test/usage-facade.test.mjs:729` HTTP：同一夹具走 `createHttpApi`
  的 `POST /usage/backfill` ⇒ `502`（此前 200），body 的 `recorded/failed/noSnapshot` 原样。

### 35.5 红绿对照（`/tmp/ledger-redctl`：`git archive HEAD` 的 `fd-payments/` + `lib/`，
只把 `usage.js` 的 `backfillHealth` 换回基线实现，新测试原样拷入；工作树未动）

- `node --test /tmp/ledger-redctl/fd-payments/test/usage.test.mjs`
  → `tests 26 / pass 25 / fail 1`，恰红新增纯函数用例（`all-accounts-stalled` 断言）。
- `node --test /tmp/ledger-redctl/fd-payments/test/usage-facade.test.mjs`
  → `tests 34 / pass 32 / fail 2`，恰红新增的探针用例与 HTTP 502 用例。
- 工作树（修复后）同两条命令 → `26/26`、`34/34` 全绿。

### 35.6 复跑（本机真实输出）

| 命令 | 结果 |
|---|---|
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 272 / pass 272 / fail 0`（本批前 269；新增 3 例） |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage.test.mjs` | `tests 26 / pass 26 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage-facade.test.mjs` | `tests 34 / pass 34 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/scenario-probes.test.mjs` | `tests 15 / pass 15 / fail 0` |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0`（未新增文件，车道零改动） |
| `./node_modules/.bin/biome check fd-payments/src/usage.js fd-payments/src/service.js fd-payments/test/usage.test.mjs fd-payments/test/usage-facade.test.mjs` | `Checked 4 files in 58ms. No fixes applied.` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid` |

### 35.7 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

### 35.8 残余（如实记，不假装）

- 本轮判的仍是「账户级结果里没有可用快照」，不是「网关侧这些账户真的还有效」：
  `noSnapshot` 的语义是读端返回 null（账户在网关不存在/被删），真正的 owner→userId
  解析与重建流程归 §8.2，本机无网关。
- 混合态只在 `failed + noSnapshot` 覆盖全部账户时判红；如果 N 个账户里有一个
  「读到了快照但累计回退（`cumulative-regressed`）」，这不算停摆（读端工作正常，
  是数据口径变化），仍按既有语义绿——回退本身由聚合读面的四态与人工判断承接。

---

## 36. 本轮复核记录（2026-12-23 第九轮，基线 `9d2cc134a0`，macOS / node v26.13.0）

**修内存 store 的主键覆盖旁路：换幂等键重用同一 `id` 会静默改写首笔。**
账务语义零改动（只把「内存收、生产退」的分叉收回同一契约）；环境门一条未勾。

### 36.1 根因

生产 DDL 里 `ledger.id` 是 PRIMARY KEY、`idempotency_key` 是另一条唯一约束。
`store/postgres.js` 走 `INSERT ... ON CONFLICT DO NOTHING RETURNING`，撞主键返回空行、
按幂等键读不到 → `idempotency-conflict`（已由 `test/postgres-store.test.mjs`
「唯一冲突却按幂等键读不到（疑似主键撞车）」钉住）。

内存实现 `store/memory.js#appendLedger` 没有主键检查：`state.ledger.set(draft.id, draft)`
直接覆盖旧行，而 `ledgerByIdem` 里旧键仍指向同一个 id。于是
`appendLedger({id:"led_same", idempotency_key:"k1", amount:1000})` 后
`appendLedger({id:"led_same", idempotency_key:"k2", amount:2000})`：
钱包余额变成 3000 分、账本只剩一行 2000 分/k2，再用 k1 重放会返回 2000 分——
两笔钱合成一笔，幂等的「同一个结果」不再成立。这是测试替身与生产适配器
对同一条 DDL 约束的分叉，属于 8.1 代码面（真库判据仍 BLOCKED）。

### 36.2 修复（path:line）

- `fd-payments/src/store/memory.js:129` `appendLedger` —— 在分配 id 后、动钱包前检查
  `state.ledger.has(draft.id)`，命中即抛 `idempotency-conflict`（detail 带 id 与幂等键）。
  检查先于 `applyPosting`，被拒的那笔一分不动；同一 id + 同一幂等键仍走上面的
  幂等键分支返回 `created:false`，不误伤正常重放。
- 测试：`fd-payments/test/ledger.test.mjs:142`「同一 id 换了幂等键 ⇒ idempotency-conflict，
  不得静默覆盖旧行」——断言被拒、k1 行原样（amount 1000 分 / 键 k1）、k2 无映射、
  余额 1000 分、同键重放仍 `created:false` 且账本只有一行。

### 36.3 红绿对照（`/private/tmp/fd-redctl-memory`：工作树 fd-payments 全拷，仅把
`store/memory.js` 换回基线 `HEAD`；工作树功能代码未动）

- 旧实现：`node --test --test-concurrency=1 --test-timeout=60000 /private/tmp/fd-redctl-memory/fd-payments/test/ledger.test.mjs`
  → `tests 15 / pass 14 / fail 1`，恰红新用例（`Missing expected rejection`）。
- 交付代码（工作树）：同命令 → `tests 15 / pass 15 / fail 0`。

### 36.4 复跑（本机真实输出）

| 命令 | 结果 |
|---|---|
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/ledger.test.mjs fd-payments/test/postgres-store.test.mjs` | `tests 43 / pass 43 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 273 / pass 273 / fail 0`（本批前 272；新增 1 例） |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/scenario-probes.test.mjs` | `tests 15 / pass 15 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` | `tests 28 / pass 28 / fail 0` |
| `node --test --test-concurrency=1 scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `./node_modules/.bin/biome check fd-payments/src/store/memory.js fd-payments/test/ledger.test.mjs` | `Checked 2 files ... No fixes applied.` |
| `git diff --check` | rc=0（无空白/冲突标记） |

### 36.5 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

### 36.6 残余（如实记，不假装）

- 这条闸只保证「同一 id 不会被不同幂等键覆盖」。内存实现的订单与挂账行不在这条
  闸的覆盖里：`createOrder` 自己已有 `state.orders.has(id)` 检查，挂账行 id 由
  `nextId("pq")` 内部生成、调用方拿不到；它们要各自的主键用例时另立卡，不并进本条。
- 真库上「主键冲突 + 幂等键冲突同时发生」的语句级行为仍需要在 §8.1 的取消条件里跑；
  本轮证的是两个适配器对同一输入的契约一致（内存 → conflict，Postgres → conflict），
  不是数据库层的并发语义。

---

## 37. 本轮复核记录（2026-12-23 第十轮，基线 `0f312cdaec`，macOS / node v26.13.0）

**补上「服务令牌闸」的判据与台账。** 交付提交 `2216a28ae3` 把鉴权写进了
`fd-payments/src/http-api.js` / `server.js` / `errors.js`（注释原文「见 tasks §37」），
但本文件没有 §37，`fd-payments/test/` 里也没有一条用例会让它红——代码在、判据不在，
下一次重构可以把它整段删掉而全绿。本轮只补证据，**生产代码零改动**；环境门一条未勾。

### 37.1 根因（为什么这是缺口，不是洁癖）

`ledger-client.js` 一直在发 `Authorization: Bearer PAYMENTS_SERVICE_TOKEN`，而服务端
此前一个字都不读：令牌是单向装饰。任何能连到 `fd-payments` 端口的人都可以
`POST /credit` 给任意 owner 铸钱、`POST /market/refund` 抽走平台的余额。
鉴权闸补上之后，它自己又成了没有判据的新面：闸写错（比如把 `/health` 的豁免写成
前缀匹配、或在 service 调用之后才拒）不会有任何测试失败。

### 37.2 断言（`fd-payments/test/http-auth.test.mjs`，新文件，4 例，已按目录规则自动入车道）

| 例 | 判的是什么 | 真实判点 |
|---|---|---|
| 1 | 钱端点缺令牌/错令牌 = 401，且拒绝在 service 调用之前 | 把 service 包成 Proxy 记调用名：7 条钱端点 ×（缺/错）共 14 次拒绝后 `touched === []`；正确令牌才出现 `getWallet` |
| 2 | `/health` 与 `* /channels/:name/notify` 免服务令牌 | 回调不得先吃 401（否则真实渠道通知永远进不来），而是进到渠道验签（空参数 = `merchant-mismatch`） |
| 3 | 构造期：空令牌且未显式 `allowUnauthenticated` ⇒ 拒绝启动 | `createServer()` / 空白令牌都抛「拒绝以无鉴权方式启动」；`paymentsAuth` 如实暴露 `enforced` |
| 4 | 真 `node:http` + 真 socket：无令牌 `POST /credit` 不铸钱 | 缺令牌/错令牌两次后 `store.getWallet("mallory") === null`（连钱包都没建）；带令牌才入账 500 分 |

### 37.3 红绿对照（副本 `/private/tmp/fd-redctl-auth`：`fd-payments/` 全拷 +

`lib` 软链，只把 `http-api.js` / `server.js` / `errors.js` 换回 `2216a28ae3^`；工作树未动）

- 旧实现（无鉴权闸）：`node --test /private/tmp/fd-redctl-auth/fd-payments/test/http-auth.test.mjs`
  → `tests 4 / pass 1 / fail 3`（例 1「GET /wallet/alice 缺令牌必须 401（实际 200）」、
  例 3「缺预期异常」、例 4「actual 200 / expected 401」各恰红一次；例 2 本就与鉴权无关，保持绿）。
- 交付代码（工作树）：同命令 → `tests 4 / pass 4 / fail 0`。

### 37.4 复跑（本机真实输出）

| 命令 | 结果 |
|---|---|
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/http-auth.test.mjs` | `tests 4 / pass 4 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 277 / pass 277 / fail 0`（本批前 273；新增 4） |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/scenario-probes.test.mjs` | `tests 15 / pass 15 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/ledger-client.test.mjs` | `tests 5 / pass 5 / fail 0`（客户端那半仍是「发 Bearer」，本轮未动） |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0`（新测试文件按目录规则入车道，未改 `scripts/unit-shard.mjs`） |
| `./node_modules/.bin/biome check fd-payments/test/http-auth.test.mjs` | `Checked 1 file ... No fixes applied.` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid` |

### 37.5 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

### 37.6 残余（如实记，不假装）

- 本轮证的是**本进程内**的鉴权闸。令牌与模块同机部署时，`PAYMENTS_SERVICE_TOKEN`
  仍要在网关进程（`ledger-client.js`）与支付服务两处都配；「凭据只在支付服务进程」
  那一条仍是 6.3 / §8.4 的独立部署问题，没有被这条闸替代。
- 闸只管「谁可以调用钱端点」。调用方拿到令牌后的越权（例如替别人 owner 记账）不在
  本轮范围：模块与支付服务之间目前是单租户信任边界，按 actor 授权要等 §8.4 的独立
  部署与调用者身份一起设计。

---

## 38. 本轮复核记录（2026-12-23 第十一轮，基线 `68bb5ee044`，macOS / node v26.13.0）

**修「坏请求形状被谎报成账本库故障」。** 账务语义零改动；环境门一条未勾。

### 38.1 根因（真 TCP 复现）

`POST` 的请求体是 JSON `null`（`curl -d null`、某些 SDK 的「无参数」序列化）时：

- `service.debit` / `redeem` / `manualCredit` / `refund` 用解构读字段，`null` 在
  门面里抛 `TypeError: Cannot destructure property 'owner' ... as it is null`；
- `fd-payments/src/server.js` 的兜底把非 `PaymentsError` 一律归成
  **500 `store-unavailable`**。调用方发错请求，运维却会按「账本库挂了」去查库。
- 数组 / 标量 / 字符串体走别的分支时同样会得到不相干的错误码（`/split` 报
  「idempotencyKey 必填」，`/credit` 报「amount 必须是正整数」），根因都是
  「请求体不是对象」被拆成了四条不一致的次生错误。

同一文件里 HTTP 路由对**坏 URL** 早就补了同类闸（`http-api.js:117` 的注释：
「把『调用方发了坏 URL』谎报成『账本库挂了』」），但 `body` 这一半从未判形。

### 38.2 改动（path:line）

- `fd-payments/src/http-api.js` 新增 `isPlainBody`（普通对象判定），并在
  `verb === "POST"` 分支、任何 `service.*` 调用之前统一判形：`null` / 数组 /
  标量一律 `400 invalid-argument`，不进入门面。`/usage/backfill` 显式豁免：
  它的 body 本来就是可选（空 = 用配置里的账户表），`body ?? {}` 的旧语义保留。
  判形只对**已知写路由**生效（`KNOWN_POST_ROUTES` 与 dispatch 分支一一对应）：
  未知 POST 路径仍是 404「没有这个端点」，不被一个坏 body 抢成 400——否则
  拼错 URL 的调用方会去查请求体，真正的问题（路由不存在）被掩掉。
- 测试两处，一纯函数一真跑（AGENTS.md 的协议适配类改动要求真跑路径）：
  - `fd-payments/test/http-api.test.mjs` 新增用例：**10 条钱相关写端点** × 4 种坏体
    （`null` / `[]` / 字符串 / 数字）全部 `400 invalid-argument`；用 Proxy 记账
    断言 `touched === []`（拒绝发生在**任何** service 调用之前，被拒请求不留半笔），
    钱包余额不动；另断言未知 POST 路径 + `null` 体仍是 `404`（不是 400）。
  - `fd-payments/test/end-to-end.test.mjs` 新增用例：真 `node:http` + 真 socket
    发 `body: "null"`，4 条写端点都得到 `400`（不是 `500`），且钱包未创建、流水为空。

### 38.3 红绿对照（无需副本：先加用例、再改实现，红是真红）

改实现之前，同一断言（`/tmp/null-body.test.mjs`，与新增用例同形）在基线代码上：

```
✖ POST body null must be 400 invalid-argument, not a throw
  TypeError [Error]: Cannot destructure property 'owner' of ... as it is null.
    at Object.debit (fd-payments/src/service.js:161:26)
    at dispatch (fd-payments/src/http-api.js:209:49)
```

改实现之后同一断言 `pass 1 / fail 0`；真 socket 上 `body: "null"` 的四个端点
从 `500 store-unavailable` 变为 `400 invalid-argument`（手测输出见本节末）。

### 38.4 复跑（本机真实输出）

| 命令 | 结果 |
|---|---|
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/http-api.test.mjs` | `tests 11 / pass 11 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/end-to-end.test.mjs` | `tests 7 / pass 7 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 279 / pass 279 / fail 0`（本批前 277） |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/scenario-probes.test.mjs` | `tests 15 / pass 15 / fail 0` |
| `./node_modules/.bin/biome check fd-payments/src/http-api.js fd-payments/test/http-api.test.mjs fd-payments/test/end-to-end.test.mjs` | `Checked 3 files ... No fixes applied.` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid` |

真 socket 修后手测（`node /tmp/probe-null-body.mjs`）：

```
/debit 400 {"ok":false,"code":"invalid-argument","reason":"请求体必须是 JSON 对象（不能是 null / 数组 / 标量）"}
/redeem 400 ...
/manual-credit 400 ...
/refund 400 ...
```

### 38.5 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

### 38.6 残余（如实记，不假装）

- 这条闸只判「请求体是不是对象」。对象内部字段的缺失/类型错仍由各门面自己的
  `invalid-argument` / `invalid-amount` 报（形状是 `400`，根因可读），不在这里
  抄第二份字段校验——那会与门面漂移。
- `GET` 路由的 query 形状（例如 `/wallet/:owner` 之外的新读面）不在本轮范围；
  现有 GET 读面都不读请求体。
- 真 socket 用例的「钱包未创建」只在本进程的 memory store 上可判；Postgres 上
  「坏请求不建钱包」同一结论由「不进入门面」保证，不另起真库用例（§8.1 环境门）。
### 38.3 红绿对照（`/tmp/fd-redctl38`：只把 `http-api.js` 换回基线 `HEAD`）

新用例（纯函数那条，含 Proxy「拒绝在 service 之前」与 10 条写路由）在基线代码上：

```
✖ POST 体不是 JSON 对象（null / 数组 / 标量）→ 400 invalid-argument，拒绝在 service 调用之前
  TypeError [Error]: Cannot destructure property 'owner' of ... as it is null.
    at Object.debit (fd-payments/src/service.js:161:26)
    at dispatch (fd-payments/src/http-api.js:209:49)
```

同文件 `tests 11 / pass 10 / fail 1`（只红这一条）；交付代码 `tests 11 / pass 11 / fail 0`。

真 socket 上（同一副本只换 `http-api.js`）`body: "null"` 的四条写端点从
`500 store-unavailable` 变为 `400 invalid-argument`（手测输出见本节末）。

### 38.4 复跑（本机真实输出）

| 命令 | 结果 |
|---|---|
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/http-api.test.mjs` | `tests 11 / pass 11 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/end-to-end.test.mjs` | `tests 7 / pass 7 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 279 / pass 279 / fail 0`（本批前 277） |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/scenario-probes.test.mjs` | `tests 15 / pass 15 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` | `tests 28 / pass 28 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 tmp/tide-verify-repro/e2e-real-process.mjs` | `tests 1 / pass 1 / fail 0`（真进程 + 真 TCP；跑后已把 evidence 产物还原） |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `./node_modules/.bin/biome check fd-payments/src/http-api.js fd-payments/test/http-api.test.mjs fd-payments/test/end-to-end.test.mjs` | `Checked 3 files ... No fixes applied.` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid` |

真 socket 修后手测（`node /tmp/probe-null-body.mjs`）：

```
/debit 400 {"ok":false,"code":"invalid-argument","reason":"请求体必须是 JSON 对象（不能是 null / 数组 / 标量）"}
/redeem 400 ...
/manual-credit 400 ...
/refund 400 ...
```

### 38.5 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，
解除条件见各条目原文。本轮不改账务语义、不勾任何环境门。

### 38.6 残余（如实记，不假装）

- 这条闸只判「请求体是不是对象」。对象内部字段的缺失/类型错仍由各门面自己的
  `invalid-argument` / `invalid-amount` 报（形状是 `400`，根因可读），不在这里
  抄第二份字段校验——那会与门面漂移。
- `GET` 路由的 query 形状（例如 `/wallet/:owner` 之外的新读面）不在本轮范围；
  现有 GET 读面都不读请求体。
- 真 socket 用例的「钱包未创建」只在本进程的 memory store 上可判；Postgres 上
  「坏请求不建钱包」同一结论由「不进入门面」保证，不另起真库用例（§8.1 环境门）。

## 39. 本轮复核记录（2026-12-25 第十二轮，基线 `c8733c6d19`，macOS / node v26.13.0）

**基线已含 CI 修绿的 main 合并 + 补 6 条「有代码无用例」的负例。** 生产代码零改动；环境门一条未勾。

### 39.1 上轮 verify 阻断项在新基线的状态（先证前提）

上一轮 verify（`notes/verify.md`，base `400bad1190`）verdict=block 的唯一原因是公开仓 CI 红在两个
**与本 change 无关**的文件：`lib/drive-plan-visible.test.js:248` 与 `lib/native-delivery-retirement.test.js:43`。
本轮基线 `c8733c6d19` 是 `origin/main` 合并后的提交（含 main `2a6e49d9ca` / `c2ddd8f80d` 两处修绿），
本机同一命令 38/38 全绿（见 39.4）。本 change 的支付树相对上轮 HEAD `400bad1190` 无改动
（`git diff --stat 400bad1190 HEAD -- fd-payments gateway/market.js gateway/packs.js gateway/packs-internal-routes.js ...`
只多出他人 change 新增的 `fd-payments/test/judge-fix-faces.test.mjs`，不在本 change 判据内）。

### 39.2 改动（path:line；本轮只补测试）

覆盖率实测（`node --test --experimental-test-coverage fd-payments/test/`）显示两组**有代码、无用例**的负例闸：

- `fd-payments/src/split.js:123-129` `drawFromReceivables` 的「可动用应收不足」闸未命中。
  `fd-payments/test/split-conservation.test.mjs:616-643` 新增：买家付得起差价（40−30=10 分）但
  供应商 acme 没有在先应收 → `insufficient-balance`，`detail.owner === "acme"`、`detail.amount === 30_00`
  且消息是「可动用应收不足」；断言整笔回滚（买家仍是 100_00、acme/platform 无钱包无流水、buyer 账本只剩 fund、对账平）。
  只钉错误码不够：去掉这道闸后 store 的余额闸仍会抛 `insufficient-balance`，所以必须钉属主/消息/回滚才能分辨哪道闸生效。
- `fd-payments/src/channels/epay.js:87-121` 与 `fd-payments/src/topup.js:176-179` 的 5 条回调边界闸未命中，
  `fd-payments/test/payment-callback.test.mjs:167-244` 各补一条负例并断言「不入账」：
  - `:167` 商户号不符（别的 pid，同 key 签名仍合法）⇒ `merchant-mismatch`，`acknowledge=false`，订单仍 pending；
  - `:182` `sign_type=RSA`（MD5 sign 仍对）⇒ `unsupported-sign-type`；
  - `:194` 验签过但缺 `out_trade_no` ⇒ `invalid-argument`（`acknowledge=true` 让渠道不再重试）；
  - `:204` 验签过但 `money=0.00` ⇒ `invalid-amount`（`acknowledge=true`）；
  - `:218` 旧渠道（stripe）pending 单被 epay 回调冒领 ⇒ `order-channel-mismatch` + `callback-rejected` 留痕。

### 39.3 红绿对照（变异控制：`/tmp/fd-mut`，每个副本只改一行实现，测试文件与交付同内容）

| 变异 | 结果 |
|---|---|
| `split.js:123` `if (balance < amount)` → `if (false && ...)` | `split-conservation.test.mjs` tests 25 / pass 24 / fail 1（只红新增那条） |
| `epay.js:87` 商户号闸 → `if (false && ...)` | `payment-callback.test.mjs` tests 35 / pass 34 / fail 1（只红 `:167`） |
| `epay.js:90` sign_type 闸 → `if (false && ...)` | tests 35 / pass 34 / fail 1（只红 `:182`） |
| `epay.js:110` out_trade_no 闸 → `if (false && ...)` | tests 35 / pass 34 / fail 1（只红 `:194`） |
| `epay.js:119` amount<=0 闸 → `if (false && ...)` | tests 35 / pass 34 / fail 1（只红 `:204`） |
| `topup.js:176` 渠道比对闸 → `if (false && ...)` | tests 35 / pass 34 / fail 1（只红 `:218`） |

交付树（未变异）：两文件合计 `tests 60 / pass 60 / fail 0`。

### 39.4 复跑（本机真实输出）

| 命令 | 结果 |
|---|---|
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/` | `tests 289 / pass 289 / fail 0`（本批前 283） |
| `node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/scenario-probes.test.mjs` | `tests 15 / pass 15 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-market-revenue-share.mjs scripts/test-platform-billing.mjs` | `tests 28 / pass 28 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 scripts/test-sub2api-usage.mjs scripts/test-turn-pricing.mjs scripts/test-task-cost-stamper.mjs scripts/test-agent-serving.mjs` | `tests 106 / pass 106 / fail 0` |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=120000 lib/native-delivery-retirement.test.js lib/drive-plan-visible.test.js` | `tests 38 / pass 38 / fail 0`（上轮 verify 的阻断项已随基线修绿） |
| `./node_modules/.bin/biome check fd-payments/test/split-conservation.test.mjs fd-payments/test/payment-callback.test.mjs` | `Checked 2 files ... No fixes applied.` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid` |
| 覆盖率（`node --test --experimental-test-coverage fd-payments/test/`） | `split.js` 96.18%（123-129 已命中）、`epay.js` 98.48%（仅 85-86 未命中）、`topup.js` 94.80%（176-179 已命中） |

### 39.5 未勾（环境门，判据一条未被替代）

6.3 进程级凭据隔离、7.2 真服务+真网关端到端、7.3 GitHub CI、8.1 真 Postgres、
8.2 网关联调、8.4 独立仓/独立部署——全部 **BLOCKED(needs-environment)**，解除条件见各条目原文。
本轮只补测试，不勾任何环境门。

### 39.6 残余（如实记，不假装）

- 仍未被用例命中的分支（不补：要么运行时已被前一道闸挡住，要么需要真实并发交错）：
  `epay.js:85-86`（verifyNotify 渠道未配置——`handleCallback` 在 `topup.js:160` 的渠道闸已先拦，
  `payment-callback.test.mjs:396` 钉的是那条）；`topup.js:210-216`（并发 CAS 两分支——内存事务串行下
  `Promise.all` 未稳定交错，并发正确性由 `payment-callback.test.mjs:110`「并发重放仍只入账一次」兜住）；
  `split.js:58-59`（`shareOf` 构造保证恒 false 的守恒断言）、`split.js:337-342`（注释已记「构造不可触发」）。
- 公开仓 CI 是否在本基线 + 本分支跑出 success 仍属 7.3（环境门）：本轮只证本机同一命令 38/38 绿，
  CI 判词由验证岗（`bl-add-payment-ledger-infrastructure--verify`）复核。
