# Design

## Context

- 今天唯一"钱客户端" `lib/sub2api-admin.js`（`createSub2apiClient`）打的是萬星词元（sub2api，OpenAI 兼容 LLM 网关）的 admin API：`adjustBalance({userId, amountUsd, operation, idempotencyKey})`、`readUser`、`findUserByEmail`、`readUserUsageToday`。5 个模块直用：`server/turn-pricing.js`、`gateway/market.js`、`gateway/packs.js`、`gateway/packs-internal-routes.js`、`agent-runner/manager.js`。
- 已核实 new-api（sub2api 上游）余额调整支持双向：controller/user_quota.go 有 `user.quota_add` / `user.quota_subtract`（`operation: "add" | "subtract"`）。→ 额度桥可双向。
- new-api 自带成熟**在线充值**（controller/topup*.go、subscription_payment_epay.go、service/epay.go、topup_stripe.go 等）与**兑换码**（redemption.go）——收单/回调/验签/重放的成熟实现，可作 adapter 内核，不必手写。
- `platform-billing` spec 现状：redeem/手动充值；在线网关 unconfigured。
- 用户要求：独立基础设施层（很多 packs/不同业务场景都用）、单独管理、**不放萬星词元**（担心业务财务污染网关）。

## Goals / Non-Goals

**Goals:**
- 独立 `fd-payments` 服务：钱包账本 + 收单 + 退款/冲正 + 订阅 + 多业务分账 + 对账，单独管理。
- sub2api 退化为纯额度执行体；业务财务一律不进网关。
- packs/模块只对 fd-payments 记账；渠道可替换不动下游。
- 收单/回调复用开源成熟实现，不手写支付协议。

**Non-Goals:**
- 不在本 change 决定收单资质/商户号（运营侧决策）；只做"资质缺失时诚实不可用"。
- 不重写 new-api 的支付协议实现（借其逻辑做 adapter）。
- 不改 sub2api 自身余额闸语义（它继续判"额度够不够"）。

## Decisions

### D1. `fd-payments` 独立服务/独立仓/独立 DB（用户定"独立的"）

钱包账本是自有数据库（不是 sub2api 的库）。理由：单独管理、独立对账、独立部署、独立扩缩；sub2api 只被它调额度。这也把"网关 admin 凭据"收敛到 fd-payments 一处（模块不再持有）。

### D2. 钱包账本 = 唯一事实源，网关额度是派生

三类流水：`recharge`（充值入账）、`consume`（消费扣减）、`split`（分账挂账）。对账恒等式：`Σrecharge − Σconsume − Σsplit = 当前余额 + 挂账`。**网关余额是从钱包"推"过去的派生量**（经额度桥），不是事实源——所以"钱包成功、网关失败"可重试补，"网关成功、钱包失败"设计上不可能（先写钱包、再推网关）。

### D3. 额度桥：钱包 → sub2api `adjustBalance`（add/subtract）

`fd-payments` 内部保留 `createSub2apiClient` 作为依赖。入账→`adjustBalance(add)`；退款→`subtract`（已确认支持）。桥调用失败→"待补额度"挂账 + 重试；读面如实显示"额度未同步"。消费扣减仍由 sub2api 自身按用量扣（它本来就是干这个的）——钱包的 `consume` 流水来自 sub2api 的 usage 事件回填（既有 `sub2api-usage.js` 读，移到 fd-payments 侧聚合）。

### D4. 收单 adapter：借 new-api 的 epay/stripe 做内核

渠道 adapter 内部复用 new-api 的收单逻辑（下单、异步回调验签、状态机、重放防护），`fd-payments` 只负责"意图 → 调 adapter → 回调 → 幂等入账 + 额度桥"。首接 **epay（中国可用、new-api 已内置）**；Stripe 作海外可选。**不手写支付协议**。每渠道 = 一个 adapter，接口统一，换渠道不动下游。

### D5. 多业务分账同一账本

分账维度：`owner`(钱包主体) × `dimension`(pack / 业务线 / 市场成交记) × `amount`。市场成交三方（买家扣、平台抽成、供应商挂账）落同一账本的同一成交记，守恒校验。**不为每个业务另立账**——这是"很多 packs 要调用"的正解：它们共享一本账的不同维度。

### D6. 对外 API 稳定，模块只见账本

`fd-payments` 对外（内部网络）暴露：`GET /wallet/:owner`（余额+流水）、`POST /debit`（业务扣减）、`POST /credit`（业务入账/退款）、`POST /split`（分账挂账）、`POST /topup/intent` + 渠道回调、`GET /reconcile/:owner`。packs/模块调这些，**不持渠道/网关凭据**。

### D7. 迁移：5 个现调模块改走 fd-payments

`turn-pricing`/`market`/`packs`/`packs-internal-routes`/`agent-runner` 从直连 `createSub2apiClient` 改为调 `fd-payments`；`createSub2apiClient` 保留为 fd-payments 内部依赖。迁移期间语义不变（`platform-billing` 的余额闸/回合结算/市场结算口径不动，只换底座）。

## Risks / Trade-offs

- **多一层服务**：fd-payments 引入一跳延迟与运维面。缓解：它无状态 + 自有轻 DB；关键路径（余额读）可缓存。相对"业务财务塞进网关"的长期风险，这层值得。
- **钱包与网关最终一致**：额度桥是最终一致（先钱包后网关 + 重试）。缓解：对账口径以钱包为源、网关为派生；"待补额度"可见。
- **收单合规**：epay 是聚合网关，商户资质/主体风险归运营。缓解：spec 要求"渠道/资质缺失如实不可用"，兑换码兜底，不假绿。
- **迁移面 5 模块**：BREAKING（内部）。缓解：逐一改 + 端到端验证"充值→网关额度升→消费→对账平"。
- **与 platform-billing 的关系**：本 change 不动其行为契约，只换底层；archive 时需确认两 spec 不冲突（platform-billing 的"redeem/手动"成为 fd-payments 的入账来源之一）。
