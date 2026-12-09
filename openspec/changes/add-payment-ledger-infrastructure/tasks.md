# Tasks

> 新服务 `fd-payments`（独立仓/独立 DB/独立部署）。收单内核借 new-api 的 epay/stripe；额度桥用现有 `createSub2apiClient.adjustBalance`（已确认 add/subtract 双向）。迁移面 = 5 个现直连 sub2api 的模块。

## 1. 钱包账本（唯一事实源）

- [ ] 1.1 钱包 DB schema：`wallets`(owner, balance) + `ledger`(id, owner, kind∈{recharge,consume,split}, amount, dimension, ref, idempotency_key, created_at)。
- [ ] 1.2 入账/扣减/分账 API 全部幂等（idempotency_key 唯一约束）。
- [ ] 1.3 对账端点 `GET /reconcile/:owner`：核 `Σrecharge − Σconsume − Σsplit = balance + 挂账`。

## 2. 额度桥（钱包→网关，派生+最终一致）

- [ ] 2.1 入账后调 `createSub2apiClient.adjustBalance({operation:"add"})`；退款/冲正 `subtract`。
- [ ] 2.2 "待补额度"挂账表 + 重试；读面显示"额度未同步"。
- [ ] 2.3 先写钱包再推网关（保证"网关成功而钱包失败"不可能）；桥失败不丢、不假绿。
- [ ] 2.4 消费流水：从 sub2api usage 事件回填（迁 `sub2api-usage.js` 的读面到 fd-payments 聚合）。

## 3. 收单（渠道 adapter，复用开源）

- [ ] 3.1 下单意图 `POST /topup/intent`（金额/owner/渠道）→ 渠道 adapter → 返回支付入口。
- [ ] 3.2 回调端点：验签 + 金额核对 + 幂等（订单 id）→ 入账 + 额度桥。签名/状态机复用 new-api 的 `service/epay.go` / `subscription_payment_epay.go` 逻辑作内核。
- [ ] 3.3 渠道 adapter 接口统一；先接 epay，Stripe 作海外可选（不进 v1 硬依赖）。
- [ ] 3.4 负例：回调重放不重复入账；金额不符/验签失败不入账。

## 4. 多业务分账

- [ ] 4.1 分账 API `POST /split`（dimension=pack/业务线/成交记）。
- [ ] 4.2 市场成交：买家扣、平台抽成、供应商挂账落同一成交记同一账本，守恒校验（迁移 `gateway/market.js` 的结算到 fd-payments）。

## 5. 迁移 5 个直连模块（BREAKING 内部）

- [ ] 5.1 `server/turn-pricing.js`、`gateway/market.js`、`gateway/packs.js`、`gateway/packs-internal-routes.js`、`agent-runner/manager.js`：改调 fd-payments，不再持 sub2api admin 凭据。
- [ ] 5.2 `createSub2apiClient` 收敛为 fd-payments 内部依赖；模块侧零 sub2api admin 凭据。
- [ ] 5.3 语义不变：`platform-billing` 的余额闸/外部回合结算/市场成交口径不动，只换底座。

## 6. 诚实边界

- [ ] 6.1 渠道未配置/资质缺失 → 明确不可用 + 原因，不入账、不假"已到账"。
- [ ] 6.2 兑换码/手动入账作为账本入账来源继续可用（兜底）。
- [ ] 6.3 网关 admin 凭据仅存于 fd-payments；模块/前端不可见。

## 7. 验证链

- [ ] 7.1 `openspec validate add-payment-ledger-infrastructure --strict` 通过。
- [ ] 7.2 端到端：充值→钱包入账→网关额度升→消费扣减→分账→对账核平；回调重放/金额不符/桥失败三条负例各红一次。
- [ ] 7.3 GitHub CI 绿；渠道缺失时充值如实不可用、兑换码兜底可用。
