# fd-payments

平台独立的支付 / 账本服务核心。对应 openspec change
`add-payment-ledger-infrastructure`（proposal / design / spec `payment-ledger`）。

本目录是**可验证内核**：账本、对账、额度桥、收单回调状态机、多业务分账，
全部是注入式、无数据库依赖、`node --test` 可跑的模块。生产数据库 / 真实渠道 /
独立仓抽取在本 change 范围之外（见文末 TODO）。

## 为什么不放进 sub2api

design D1/D2：业务财务（订单、渠道、退款、分账）不进 LLM 网关。网关只回答
「额度够不够」。本账本是**唯一事实源**，网关余额是经「额度桥」推过去的派生量，
最终一致、失败可重试、读面可见「额度未同步」。

## 结构

```
src/
  ledger.js            三类流水（recharge / consume / split），全部幂等
  reconcile.js         Σrecharge − Σconsume − Σsplit = 可用余额 + 挂账；不平抛错
  quota-bridge.js      outbox：入账同事务落「待补额度」，提交后推网关，失败挂账重试
  topup.js             下单意图 → 回调验签 → 金额核对 → 幂等入账（订单状态机）
  split.js             分账维度 + 市场成交三方守恒
  channels/epay.js     易支付 V1 协议形态：签名 / 验签 / 支付入口（不手写新协议）
  channels/index.js    渠道可用性（未配置 ⇒ 明确不可用 + 原因）
  schema.js            生产 Postgres DDL + 行字段（库层兜底约束）
  store/contract.js    存储契约（唯一注入点）
  store/memory.js      测试实现：真唯一约束 / 真 CAS / 真事务回滚
  service.js           对外稳定门面（D6 的进程内形态）
  http-api.js          D6 端点表（纯函数路由，不绑端口）
  server.js            node:http 薄壳（部署时挂端口用）
```

## 四条不变式（都有负例测试）

1. **幂等**：同一 `idempotency_key` 重放返回同一笔 entry 与同一个 `balance_after`，
   余额不变；键被复用到不同金额/归属 → `idempotency-conflict`。
2. **对账**：`Σrecharge − Σconsume − Σsplit = wallet.balance`；账面被篡改、
   挂账行被删（`push-missing`）、挂账指向不存在的账本行（`push-orphan`）都会亮红。
   `reconcile()` 抛 `reconcile-mismatch`，HTTP 映射 409（非 0 退出）。
3. **先钱包后网关**：额度同步意图与入账**同事务**落库，提交后才调网关；
   桥失败不回滚入账、只留 pending 挂账 —— 「网关成功而钱包失败」结构上不可能，
   测试用 spy 证明「账本写失败时网关一次都没被调用」。
4. **收单至多入账一次**：验签 + 金额相等 + 订单 CAS + 账本幂等键四道闸；
   重放回调返回同一结果，金额不符 / 验签失败 / 未知订单一律不碰余额。

## 跑测试

```bash
node --test fd-payments/test/          # 本目录
npm run test:unit:shard -- 3/8         # 仓内单测车道（fd-payments/test 已登记）
```

测试只用 `node:test` + `assert/strict`，不依赖 DB、不联网。

## TODO / follow-up（本 change 未交付，已写进 tasks.md）

- **生产存储适配器**：把 `store/contract.js` 翻成 Postgres（`wallets` / `ledger`
  两表 + `idempotency_key` 唯一索引 + 事务；挂账表 / 订单表同库）。契约里的
  原子性要求就是 SQL 写法要求（`INSERT ... ON CONFLICT DO NOTHING RETURNING`）。
- **网关接线**：`createQuotaBridge({gateway})` 的 `gateway` 换成
  `createSub2apiClient(cfg)` 的薄适配；owner → sub2api userId 的解析仍属生产侧。
- **真实渠道**：epay 商户号 / `notify_url` / 验签向量需在上线前按渠道文档回归；
  本仓没有 vendored 的 new-api `service/epay.go`，此处是**等价协议形态**而非同源代码。
- **5 个直连模块迁移**（turn-pricing / market / packs / packs-internal-routes /
  agent-runner）：仍直连 sub2api，属 BREAKING 迁移面，未在本 change 动。
- **独立仓 / 独立部署 / 凭据收敛**：本 change 只交付内核；抽取与部署后续做。
