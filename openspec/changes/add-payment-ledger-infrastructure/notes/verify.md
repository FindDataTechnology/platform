# 验证结论 — add-payment-ledger-infrastructure

```
verdict: block
role: 验证岗（tide-verifier）
at: 2026-12-23 04:57（Asia/Shanghai）
card: bl-add-payment-ledger-infrastructure--verify
wave: backlog-1797971138240-g9sefj
repo: /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-payment-ledger-infrastructure-wt
base: 71b54c7cffdce615b44fccf6146ff6de846e60f3
HEAD: 01bd9276d74d140d3bfc2c871d2eafc0669271eb
```

**判据：CI 绿 ∧ acceptance 真判点，缺一不可。** acceptance 本轮 15/15 真绿（且有红对照）；
CI 侧：本卡基线与 HEAD **都没有 run**（`[]`），公开仓在跑的 run 跑的是**改动前快照树**。
⇒ verdict = block，change 不得进 merged。

完整证据（逐 Scenario、逐命令与真实输出）：`notes/verify-20261223-044416.md`。

## 1. CI — BLOCKED(no-run-covering)

```bash
$ gh run list --repo FindDataTechnology/platform --commit 71b54c7cffdce615b44fccf6146ff6de846e60f3 \
    --limit 5 --json headSha,conclusion,status,databaseId
[]                                        # 基线：无 run（1.0s 返回，非超时）
$ gh run list --repo FindDataTechnology/platform --commit 01bd9276d74d140d3bfc2c871d2eafc0669271eb \
    --limit 5 --json headSha,conclusion,status,databaseId
[]                                        # 交付提交：无 run
```

最近 run 是 `5af046a6`（`snapshot: paas gitee/main e734a16677`），`CI` run 51161310262 仍 in_progress
（created 2026-12-22T20:25Z，updatedAt 20:38Z）。逐 blob 对拍证明该快照**不含**本 change：

```
fd-payments/src/service.js          HEAD 68c872d6 ≠ 5af046a6 a2569a53（= 基线 71b54c7c 同 blob）
fd-payments/src/split.js            HEAD f3f94d0d ≠ 5af046a6 8aed8744
packages/facet-market/src/market.js HEAD 2ed32c88 ≠ 5af046a6 6ebb88da
```

即：公开仓绿的是**改动前基线**，本 change 的 diff 从未进入公开仓的树。
gate 里 `ci: pass` 属 `branch_point` 弱关系（只证"分支起点过了 CI"），按本岗判据不算通过。
**解除条件**：把本 change diff 推成公开仓快照，跑出覆盖上述 blob 的 `CI` success run，记下 run id 后重跑 §1 命令。

## 2. Acceptance — 15/15 真判点（本轮复跑）

```bash
$ node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/scenario-probes.test.mjs
ℹ tests 15 / pass 15 / fail 0          # 真 node:http + 真 loopback socket + 生产源码调用点检索
```

| # | Scenario | 真实判点 | 结论 |
|---|---|---|---|
| 1 | 收单不落在网关 | 网关契约函数集仅 adjustBalance/failWith/recover | PASS |
| 2 | 网关只认额度 | 真回调抓包键恰为 userId/amountUsd/operation/idempotencyKey | PASS |
| 3 | 一本账可核平 | 真 socket 混合流 → GET /reconcile 200 ok:true | PASS |
| 4 | 无平行账 | settleMarket 生产调用点 market.js:294 + 投影/账本头寸同源（跨套件） | PASS（判点偏弱） |
| 5 | 回调重复不重复入账 | ×3 重放 → 余额只加一次、gw.calls==1 | PASS |
| 6 | 金额不符不入账 | 非 200、余额 0、审计 amount-mismatch | PASS |
| 7 | 充入账后加额度 | 余额 1000、available 1000、pending 0 | PASS |
| 8 | 退款反向冲减 | 反向 subtract、余额 700、对账平 | PASS |
| 9 | 桥失败挂账不丢 | pending:1 → retry → pending:0、余额不动 | PASS |
| 10 | 业务线各自可查 | pack:p1 / line:search 同账按 dimension 聚合 | PASS |
| 11 | 市场分成守恒 | conserved:true、平台+供应商=成交价 | PASS（判点偏弱） |
| 12 | 模块只见账本 | adjustBalance 仅 lib/sub2api-admin.js:237 定义处 | PASS |
| 13 | 渠道可替换不动下游 | 业务模块 import 渠道 = 0 | PASS |
| 14 | 渠道未配置不假支付 | 503 channel-unavailable + reason、余额 0 | PASS |
| 15 | 兑换码兜底 | 渠道全挂仍入账 500、重放不双记 | PASS |

本波交付（`service.js` 意图判据修正）**有红对照**：把副本 `service.js` 换回基线版本后，
`deposit 重放不得翻转额度桥意图` 真红（`1 !== 0`，旧码重放时仍推网关）；HEAD 版本 2/2 pass。

补充复跑（真实输出）：`fd-payments/test/` **256/256**；`test-market-revenue-share.mjs` 15/15；
`test-platform-billing.mjs` 12/12；`test-unit-shard-coverage.mjs` 8/8；
`e2e-real-process.mjs` 16 步全过（真进程+真 TCP）；`openspec validate --strict` → valid；
`biome check` 4 文件 → 无修复项。

## 3. 核心流程 — N/A（如实）

`fd-payments` 无 Web 面，核心流程即上述真进程 + 真 TCP 16 步 HTTP 全链路；不伪造浏览器录屏。

## 4. 环境门（未替代，保持 BLOCKED）

6.3 进程级凭据隔离 / 7.2 真服务+真网关 / 8.1 真 Postgres / 8.2 网关联调 / 8.4 独立仓独立部署 ——
解除条件见 `tasks.md` 对应条目原文。

## 5. 边界

未改功能代码、未勾 tasks、未 commit、未合并、未动生产 tag；本轮只写本文件、
`notes/verify-20261223-044416.md`、`tmp/tide-verify-repro/out/wave-g9sefj-*.txt` 与 `tmp/tide-verify-repro/red-control/`（红对照副本）。

## 6. gate 复跑 — rc=2（unknown，非 pass）

```
$ node scripts/tide-regate.mjs bl-add-payment-ledger-infrastructure--verify --role verifier --db /Users/chengsishi/.facet/tide.db
rc=2
  ci: unknown — no CI run for commit 63b7bf627 yet (nor for its pushed base 092e6df80)
  acceptance: unknown — 1 acceptance item(s) not pass: verify-verdict
  openspec/lint: unknown — 卡片记录的 repo 是不存在的旧路径
  review row: already block (round 2) — no duplicate filed
```

gate 判不了的两条原因，如实记：①CI 无覆盖本 change 的 run（§1）；②卡片 `source.tide.repo` 指向
`…/paas-tide-drive-add-payment-ledger-infrastructure-wt`（不存在），实际 worktree 是 `…-pump-wt-…`。
本轮只把 `task_ledger.repo` 本行改成实际路径（未动 card JSON、未改 acceptance 定义）。
卡片 prompt 的 `1c70d828…`、台账 `63b7bf62…`、本卡 `71b54c7c…`、HEAD `01bd9276…` 四个提交均无 run。
