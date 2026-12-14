# 验证结论 — add-payment-ledger-infrastructure

```
verdict: block
role: 验证岗（tide-verifier）
at: 2026-12-13（本轮）
card: bl-add-payment-ledger-infrastructure--verify
wave: backlog-1797102915791-1ousr4
repo: /Users/chengsishi/finddata/paas-tide-drive-add-payment-le-wt
base: b9e19b2a52e93b8712efc66aee28f5a28d976c86
```

**判据：CI 绿 ∧ acceptance 真判点，两条缺一不可。**

## 1. CI：无覆盖本 change 的 run（no-run ≠ 绿）

命令：`gh run list --repo FindDataTechnology/platform --commit b9e19b2a52e93b8712efc66aee28f5a28d976c86 --limit 5 --json headSha,conclusion,status,databaseId`

真实输出：`[]`（零条 run 该 commit）

补充查询：`gh run list --repo FindDataTechnology/platform --limit 10 --json headSha,conclusion,status,databaseId,createdAt`

最近 10 条 run 均非 b9e19b2a5（最新为 4b23e2973 / 2026-12-12T16:46:34Z）。

**结论：CI 门 unknown，阻断 verdict=pass。**

## 2. Acceptance：222/222 单元测试全绿

命令：`cd fd-payments && npm test`

真实输出：
```
ℹ tests 222
ℹ suites 35
ℹ pass 222
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2861.756417
```

### 场景 → 判点映射（15 个 Scenario 全覆盖）

| # | Scenario | 判点 | 结果 |
|---|----------|------|------|
| 1.1 | 收单不落在网关 | 凭据边界测试：5 模块零 adjustBalance，全仓只 gateway-admin.js import admin 客户端 | PASS |
| 1.2 | 网关只认额度 | 余额闸/结算/扣减全走 fd-payments 端点，不直调网关 | PASS |
| 2.1 | 一本账可核平 | reconcile.test.mjs：Σrecharge − Σconsume − Σsplit = balance + pending | PASS |
| 2.2 | 无平行账 | 全链路测试：充值→入账→额度升→消费→分账→兑现→对账平 | PASS |
| 3.1 | 回调重复不重复入账 | payment-callback.test.mjs：重放→status=replay，账本不落第二笔 | PASS |
| 3.2 | 金额不符不入账 | payment-callback.test.mjs：amount-mismatch→409，余额不变 | PASS |
| 4.1 | 充入账后加额度 | quota-bridge.test.mjs：入账→adjustBalance(add)→额度升 | PASS |
| 4.2 | 退款反向冲减 | quota-bridge.test.mjs：refund→subtract→余额与流水一致 | PASS |
| 4.3 | 桥失败挂账不丢 | quota-bridge.test.mjs：桥挂→pending→retry→补齐 | PASS |
| 5.1 | 业务线各自可查 | split-conservation.test.mjs：pack/业务线维度各自汇总 | PASS |
| 5.2 | 市场分成守恒 | split-conservation.test.mjs：买家−100+平台+30+供应商挂70=0 | PASS |
| 6.1 | 模块只见账本 | credential-boundary.test.mjs：server/gateway/lib 零 adjustBalance | PASS |
| 6.2 | 渠道可替换不动下游 | channel-boundary.test.mjs：未注册渠道名明确拒绝 | PASS |
| 7.1 | 渠道未配置不假支付 | channel-boundary.test.mjs：epay 缺配置→503+原因 | PASS |
| 7.2 | 兑换码兜底 | gateway-port-market.test.mjs：在线渠道全挂时兑换码仍可用 | PASS |

### 端到端真 socket 证据

- `end-to-end.test.mjs`：全链路（真 socket）充值→入账→额度升→消费→市场分账→兑现→对账核平
- `end-to-end.test.mjs`：回调重放/金额不符/桥失败等负例各红一次
- `http-api.test.mjs`：真 socket 钱包读面/扣减/幂等重放
- `payment-callback.test.mjs`：真 socket GET query 回调→200 success+入账一次

## 3. 环境门（诚实记录 BLOCKED）

| 项 | 状态 | 原因 |
|----|------|------|
| 6.3 凭据进程级 | BLOCKED | 需真实部署验证 |
| 7.2 真网关端到端 | BLOCKED | 需真实 sub2api 联调 |
| 8.1 真 Postgres | BLOCKED | 需真实 PG 实例 |
| 8.2 网关联调 | BLOCKED | 需真实 sub2api |
| 8.4 独立仓/独立部署 | BLOCKED | 需先推公开仓 |

**这些为 follow-up，非本批内核交付范围。**

## 结论

本卡 **block**——CI 未绿（该 commit 无 CI run）。acceptance 判点全通过（222/222），但 CI 门缺失阻断 verdict=pass。

**解除条件**：把工作树 diff 落成 commit 推公开仓，跑出覆盖该 commit 的绿 run。