# 验证结论 — add-payment-ledger-infrastructure

```
verdict: block
role: 验证岗（tide-verifier）
at: 2026-12-23 03:55（Asia/Shanghai）续跑第 2 轮
card: bl-add-payment-ledger-infrastructure--verify
wave: backlog-1797966558857-t0cwrv
repo: /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-payment-ledger-infrastructure-wt
base: 7c0d4e8a3891e036bc727632886ddd45ebdfe507
HEAD: 2a19479e1e4218aba79a42c20c5d60fc83d00eb3
```

**判据：CI 绿 ∧ acceptance 真判点，两条缺一不可。** acceptance 本轮再跑 15/15 真绿；
CI 仍无覆盖本 change diff 的绿 run —— verdict = block，change 不得进 merged。

完整证据（逐 Scenario、逐 tasks、逐命令与真实输出）：同目录
`notes/verify-20261223-035455.md`。上一轮证据 `notes/verify-20261223-033556.md` 与之一致。

## 1. CI — BLOCKED(ci-not-covering)

```bash
$ gh run list --repo FindDataTechnology/platform --commit 7c0d4e8a3891e036bc727632886ddd45ebdfe507 \
    --limit 5 --json headSha,conclusion,status,databaseId
[]                                    # 基线：无 run
$ gh run list --repo FindDataTechnology/platform --commit 2a19479e1e4218aba79a42c20c5d60fc83d00eb3 \
    --limit 5 --json headSha,conclusion,status,databaseId
[]                                    # 交付提交：无 run
```

公开仓最近绿 run：`CI` run **51143712201**（`success`，headSha `22c6fbfc…`，提交信息
`snapshot: paas gitee/main f0879f9ab1`）——它是**基线树**的镜像，不含本 change 的 diff。
逐 blob 反证（HEAD vs 公开仓 `main`），全部不同：

```
fd-payments/src/ledger-client.js               20f207b3… vs ab2924d0…
fd-payments/src/split.js                       f3f94d0d… vs 8aed8744…（后者 = 基线 f0879f9ab1 的 blob）
fd-payments/test/gateway-port-market.test.mjs  a5b99b2e… vs c9c42799…
fd-payments/test/split-conservation.test.mjs   54f62b70… vs 104a3b6e…
packages/facet-market/src/market.js            2ed32c88… vs 6ebb88da…
scripts/test-market-revenue-share.mjs          7c94ac56… vs dce9d697…
```

gate 的 `ci: pass` 是 `branch_point` 弱关系（`server/tide-gate-probes.js:626` 原文
「WEAK … never covers」）：只证明「分支起点过了 CI」。按岗位完成判据，CI 这一片不成立。
**解除条件**：公开仓跑出覆盖上述 blob 的 `CI` success run，记下 run id 后重跑本命令。

## 2. Acceptance — 15/15 真判点（本轮复跑）

```bash
$ node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/scenario-probes.test.mjs
ℹ tests 15 / pass 15 / fail 0          # 真 node:http + 真 loopback socket + 生产源码检索
```

| # | Scenario | 真实判点 | 结论 |
|---|---|---|---|
| 1 | 收单不落在网关 | 网关契约唯一动作 `adjustBalance` | PASS |
| 2 | 网关只认额度 | 回调推送载荷仅 `userId/amountUsd/operation/idempotencyKey` | PASS |
| 3 | 一本账可核平 | 真 socket 混合流 → `GET /reconcile` 200 平 | PASS |
| 4 | 无平行账 | 生产 `packages/facet-market/src/market.js:294 settleMarket` | PASS |
| 5 | 回调重复不重复入账 | 同回调 ×3 → 余额只加一次、推 1 次 | PASS |
| 6 | 金额不符不入账 | 非 200、余额 0、审计 `amount-mismatch` | PASS |
| 7 | 充入账后加额度 | 余额与 available 同步上升 | PASS |
| 8 | 退款反向冲减 | 反向流水 + 网关 `subtract` | PASS |
| 9 | 桥失败挂账不丢 | `pending:1` → 重试后 `synced:1`、余额不动 | PASS |
| 10 | 业务线各自可查 | 同账按 `dimension` 聚合可查 | PASS |
| 11 | 市场分成守恒 | `conserved:true`、平台+供应商 = 买家扣款 | PASS |
| 12 | 模块只见账本 | 仅 `lib/sub2api-admin.js:237` 定义处；模块零命中 | PASS |
| 13 | 渠道可替换不动下游 | 业务模块 import 渠道 = 0 | PASS |
| 14 | 渠道未配置不假支付 | 503 `channel-unavailable`、三面一致 | PASS |
| 15 | 兑换码兜底 | 渠道全挂仍入账；重放不双记 | PASS |

补充复跑（本轮真实输出）：
`fd-payments/test/` → **254/254**；`tmp/tide-verify-repro/e2e-real-process.mjs` → 16 步全过
（真进程 + 真 TCP）；`scripts/test-market-revenue-share.mjs` → 15/15；
`scripts/test-platform-billing.mjs` → 12/12；`scripts/test-unit-shard-coverage.mjs` → 8/8；
`openspec validate … --strict` → `is valid`；`biome check`（3 文件）→ 无修复项。

## 3. 核心流程 — N/A（如实）

`fd-payments` 无 Web 面（`grep -rn "fd-payments" web/src` → 0），核心流程即上述真进程 + 真 TCP
16 步 HTTP 全链路；不伪造浏览器录屏。

## 4. 环境门（未替代，保持 BLOCKED）

6.3 进程级凭据隔离 / 7.2 真服务+真网关端到端 / 8.1 真 Postgres / 8.2 网关联调 /
8.4 独立仓独立部署 —— 解除条件见 `tasks.md` 对应条目原文。

## 5. gate 复跑（本轮）

```
$ node scripts/tide-regate.mjs bl-add-payment-ledger-infrastructure--verify --role verifier \
    --db /Users/chengsishi/.facet/tide.db
ci branch point: recorded base f28c47ca8 drifted past the lane fork (not an ancestor of 7c0d4e8a3); judging the true branch point f0879f9ab
bl-add-payment-ledger-infrastructure--verify [running] → verdict block (missing: acceptance)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: pass
  acceptance: fail — 1 acceptance item(s) not pass: verify-verdict
  openspec: pass
  lint: pass
  review row: already block (round 1) — no duplicate filed
  blocked transition skipped: not_ready
rc=1
```

## 6. 边界

未改功能代码、未勾 tasks、未 commit、未合并、未动生产 tag；本轮只写本文件、
`notes/verify-20261223-035455.md` 与 `tmp/tide-verify-repro/out/verify-round2-*.txt`。
本 harness 未挂载 `report_status` MCP，不假装调用；台账以 `wave_reviews` 里 verifier 行为准。
