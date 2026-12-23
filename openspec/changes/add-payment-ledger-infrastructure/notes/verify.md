# 验证结论 — add-payment-ledger-infrastructure

```
verdict: block
role: 验证岗（tide-verifier）
at: 2026-12-23 14:33（Asia/Shanghai）
card: bl-add-payment-ledger-infrastructure--verify
wave: backlog-1798006341241-jnl3ux
repo: /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-payment-ledger-infrastructure-wt
base: 6999144fb627f12ab947fbb7d4298e0d086108ad
HEAD: 9d2cc134a0afc27fc1742e7f6258204e6671fa8b
```

**判据：CI 绿 ∧ acceptance 真判点，缺一不可。** acceptance 本轮 15/15 真绿（且有红对照）；
CI 侧：本卡基线与 HEAD **都没有 run**（`[]`），公开仓最新 run 跑的是**改动前快照树**（逐 blob 可证）。
⇒ verdict = block，change 不得进 merged。

完整证据（逐 Scenario、逐命令与真实输出）：`notes/verify-20261223-143312.md`。

## 1. CI — BLOCKED(no-run-covering)

```bash
$ gh run list --repo FindDataTechnology/platform --commit 6999144fb627f12ab947fbb7d4298e0d086108ad \
    --limit 5 --json headSha,conclusion,status,databaseId
[]                                        # 基线：无 run（3.4s 返回，非超时）
$ gh run list --repo FindDataTechnology/platform --commit 9d2cc134a0afc27fc1742e7f6258204e6671fa8b \
    --limit 5 --json headSha,conclusion,status,databaseId
[]                                        # 交付提交：无 run
```

最近公开 run 是 `25d54b90`（`snapshot: paas gitee/main eb1037f98b`，2026-12-23T06:11:48Z），
其中 `CI` run 51263396430 仍 `in_progress`（e2e shard 3/4 未完成）。逐 blob 对拍证明该快照**不含**本波 diff：

```
fd-payments/src/service.js  base 3142c6dc = snapshot 3142c6dc ≠ HEAD fba64607
fd-payments/src/usage.js    base 53092a86 = snapshot 53092a86 ≠ HEAD 115aa43c
```

即：公开仓绿的是**改动前基线**，本 change 的 diff 从未进入公开仓的树。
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
| 4 | 无平行账 | settleMarket 生产调用点 packages/facet-market/src/market.js:305 + 跨套件同源 | PASS（判点偏弱） |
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

本波交付（`usage.js` 混合停摆判定）**有红对照**：副本换回基线 `usage.js` 后，
`usage-facade.test.mjs` 两条新用例真红（`expected all-accounts-stalled, got ok:true/null`）；HEAD 版本 60/60 pass。

补充复跑（真实输出）：`fd-payments/test/` **272/272**；`test-market-revenue-share.mjs` 16/16；
`test-platform-billing.mjs` 12/12；`test-unit-shard-coverage.mjs` 8/8；`test-sub2api-usage.mjs` 11/11；
`e2e-real-process.mjs` 16 步全过（真进程+真 TCP）；`openspec validate --strict` → valid；
`biome check` 4 文件 → 无修复项。

## 3. 核心流程 — N/A（如实）

`fd-payments` 无 Web 面（`web/src` 对 fd-payments 零引用，无 wallet/reconcile 路由），核心流程即上述
真进程 + 真 TCP 16 步 HTTP 全链路；本轮浏览器工具面不可用（`ego-browser` 不在 PATH、
ego lite headless rc=134、browser-client 原生模块签名无效），不伪造登录态录屏。
账本读面 `GET /wallet/alice`、`GET /reconcile/alice` 本轮真进程返回 200（余额 5000、对账 holds:true）。

## 4. 环境门（未替代，保持 BLOCKED）

6.3 进程级凭据隔离 / 7.2 真服务+真网关 / 8.1 真 Postgres / 8.2 网关联调 / 8.4 独立仓独立部署 ——
解除条件见 `tasks.md` 对应条目原文。

## 5. 边界

未改功能代码、未勾 tasks、未 commit、未合并、未动生产 tag；本轮只写本文件、
`notes/verify-20261223-143312.md`、`tmp/tide-verify-repro/out/r3-*.txt` 与 `/tmp/fdmut-r3*`（红对照副本）。

## 6.1 自证陷阱实测（已修正）

首次复跑时 §6 原文引用了判据字面量（反引号包住的同一字符串），`file-contains` 因此判
`acceptance: pass`，gate 出 `verdict: unknown (missing: ci)`（`--json` rc=2，`notes/verify-1798007688168.md`）。
这不是证据：文件里只有「引用判据」没有「判过结论」。已把那处字面量改成描述性表述，gate 恢复
`acceptance: fail`（正确）。教训：判据文件不得包含判据字面量本身。

## 6. gate 复跑 — rc=1（block，非 pass）

```
$ node scripts/tide-regate.mjs bl-add-payment-ledger-infrastructure--verify --role verifier --db /Users/chengsishi/.facet/tide.db
  ci branch point: recorded base 9d2cc134a drifted past the lane fork (not an ancestor of 6999144fb); judging the true branch point 6999144fb
bl-add-payment-ledger-infrastructure--verify [running] → verdict block (missing: ci,acceptance)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit 6999144fb yet (nor for its pushed base 6999144fb) [base recomputed: 9d2cc134a → 6999144fb]
  acceptance: fail — 1 acceptance item(s) not pass: verify-verdict
  openspec: pass
  lint: pass
  review row: already block (round 1) — no duplicate filed
  blocked transition skipped: not_ready
REGATE_RC=1
```

- `acceptance: fail` 的原因是卡片判据 `verify-verdict` 要求 `notes/verify.md` 含判过标记；
  本轮 CI 不绿，按「判不出 pass 时必须不写这一行」不写。该字面量不在本文件中——否则 `file-contains`
  会把「引用判据原文」误读成判过（本轮实测过一次假绿，见 §6.1）。
- gate 用的 wave 是台账行的 `backlog-1797687533996-l0qp57`（已是 closed）；卡片 prompt 里的
  `backlog-1798006341241-jnl3ux` 在 `task_ledger`/`wave_ledger` 中不存在（未改台账）。
- 原文：`tmp/tide-verify-repro/out/r3-regate.txt`；gate 自动落的证据文件：
  `notes/verify-1798007644543.md`。
