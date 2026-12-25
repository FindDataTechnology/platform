# Proposal: add-payment-ledger-infrastructure

## Why

全系统的"钱"现在长在一个**LLM 网关**身上，而这正是风险所在。事实核对：

- `platform-billing` spec 明写「Day-one recharge is operator-managed (redeem codes or manual) — **the built-in payment gateway remains unconfigured**」——今天**没有在线收单**，充值靠人手动加余额。
- 现有唯一"钱客户端" `lib/sub2api-admin.js` 的 `createSub2apiClient` 只有 `adjustBalance`（充值/调额度）+ 读余额/用量，被 5 个模块直接调；它打到的是 **萬星词元（sub2api，一个 OpenAI 兼容的 LLM 网关）** 的 admin API。
- 也就是说：**收单、退款、订阅、多业务分账这些"业务财务"要么不存在，要么一旦要做就要硬塞进 LLM 网关**——而网关只有"余额够不够/组/配额"的概念，没有订单、支付状态机、退款、分账。硬塞必然长出平行账、对不上账，这正是用户明确担心的。

与此同时，**很多 packs、不同业务线、市场成交**都要用"钱"：部署闸要用余额、外部回合要按分钟结算、MCP 生态要免费额度+超额、市场成交要买家扣款+平台抽成+供应商挂账——它们现在各自直接对 `createSub2apiClient` 说话，**没有一个地方能对平"充了多少 / 花了多少 / 分成多少"**。

**结论**：需要一层**独立的支付/账本基础设施**（`fd-payments`），把"钱包、收单、退款、订阅、分账、对账"收进一处单独管理；**萬星词元（sub2api）退化为纯"模型额度执行体"**，不再承担任何业务财务。业务模块（packs 等）只对 `fd-payments` 记账，不直连 sub2api、不直连支付渠道。

## What Changes

- **独立服务 `fd-payments`**（自有数据库存钱包账本）：
  - **钱包账本**：账户、余额、流水（充值入账 / 消费扣减 / 分账挂账三类），一个账本可对账。
  - **收单**：下单意图 → 渠道 adapter → 回调校验（签名 + 金额核对 + 幂等）→ 钱包入账 + 经"额度桥"给 sub2api `adjustBalance(add)` 加额度。退款/冲正反向（`subtract`）。
  - **订阅 / 预付费**：在同一账本表达，不另立平行账。
  - **业务分账**：packs / 业务线 / 市场成交各自的流水归属与对账，全部落在同一账本。
  - **对外稳定 API**：packs 与各模块只调 `fd-payments`；它们不知道渠道、不直接碰 sub2api。
- **额度桥**：`fd-payments` ↔ sub2api `adjustBalance`（`add`/`subtract` 双向，已确认 new-api 支持 `user.quota_add`/`user.quota_subtract`）。sub2api 只当"模型额度够不够"的执行体。
- **不手写支付协议**：收单/回调校验复用开源成熟实现（new-api 的 `epay`/`stripe` 逻辑）作为 adapter 内核，`fd-payments` 只是接线 + 账本 + 幂等。
- **下游不改语义**：部署闸/外部回合/MCP/市场成交读的仍是"余额"，但余额的来源统一经 `fd-payments`。

## Capabilities

### New Capabilities

- `payment-ledger`: 平台独立的支付与账本基础设施——钱包（账户/余额/流水）、收单（意图→渠道→回调→幂等入账）、退款/冲正、订阅、多业务分账、对账；以及"业务财务不进 LLM 网关"的边界。

## Impact

- **新增服务** `fd-payments`（独立仓/独立部署/独立 DB）。**BREAKING**（对内部调用方）：计费相关调用从"直连 `createSub2apiClient`"改为"经 `fd-payments`"——迁移面是 5 个现调模块（turn-pricing / gateway/market / packs / packs-internal-routes / agent-runner），逐一改走新 API，过程中 `createSub2apiClient` 作为 `fd-payments` 内部依赖保留。
- 复用：new-api 的 `epay`/`stripe` 收单逻辑作为渠道 adapter 内核；`createSub2apiClient.adjustBalance` 作为额度桥。
- 渠道：先接 epay（中国可用、开源、new-api 已内置），Stripe 作为海外可选。
- 合规：收单资质/商户号归运营侧决策；本 change 只做技术基建与"资质缺失时诚实不可用"的边界。
- 与既有 spec 的关系：`platform-billing` 的"redeem/手动充值"降为 `fd-payments` 的一个充值渠道来源；其"余额闸/外部回合结算/市场成交结算"语义不变，只是底层从直连 sub2api 改为经 `fd-payments`。
