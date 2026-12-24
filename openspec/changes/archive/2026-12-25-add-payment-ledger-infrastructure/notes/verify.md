# 验证结论 — add-payment-ledger-infrastructure

```
verdict: block
role: 验证岗（tide-verifier）
at: 2026-12-24 16:49（Asia/Shanghai）
card: bl-add-payment-ledger-infrastructure--verify
wave: backlog-1798097458157-oye0ly
repo: /Users/chengsishi/finddata/paas-tide-pump-wt-drive-add-payment-ledger-infrastructure-wt
base: 400bad1190fb6f55c8a0ed5b25c11e1e158e6732
HEAD: 400bad1190fb6f55c8a0ed5b25c11e1e158e6732（drive/add-payment-ledger-infrastructure）
```

**判据：CI 绿 ∧ acceptance 打到真实判点，缺一不可。** 本轮（16:37–16:49 复跑）acceptance 15/15 真判点 PASS
（另有真进程+真 TCP 16 步 E2E、fd-payments 全量 279/279、4 个补充套件全绿、openspec strict valid）。
**CI 侧不绿**：

1. 卡片指定命令对提交 `400bad1190f` 返回 `[]`（0.824s 返回，非超时）；
2. 公开仓最新 `CI` run `51497128058`（snapshot `8f23ec1f` = `snapshot: paas gitee/main 938524f7fb`）
   结论 = **failure**（unit shards 1/8、6/8、7/8 红）；该快照 base `938524f7fb` 是 HEAD 的祖先
   （不覆盖 HEAD 后期提交），其 fd-payments / gateway 树与 HEAD 完全同 hash、支付源码 blob 全同；
3. 本地 HEAD 复现同红：`lib/drive-plan-visible.test.js:248`（断言处 :254）1 条失败
   （`tests 38 / pass 37 / fail 1`，rc=1）；快照 CI 另有一条
   `lib/native-delivery-retirement.test.js:43`（A3 mattermost）已在 HEAD 上由后续 main 提交修绿。

⇒ verdict = block，change 不得进 merged。完整证据与逐 Scenario 表：
`notes/verify-20261224-164909.md`（本文件为 gate 判据入口）。

## 1. CI — FAIL（无绿 run 覆盖本 change）

```bash
$ gh run list --repo FindDataTechnology/platform \
    --commit 400bad1190fb6f55c8a0ed5b25c11e1e158e6732 \
    --limit 5 --json headSha,conclusion,status,databaseId
[]                                        # real 0.824s，非超时；原文 out/verify-r4-ci-exact.txt
```

```bash
$ gh run view 51497128058 --repo FindDataTechnology/platform \
    --json headSha,conclusion,status,jobs -q '.headSha, .conclusion, .status, (.jobs[] | "\(.name)\t\(.conclusion)")'
8f23ec1f08357e1ae5c4313ad4f5b8505fb18e68
failure
completed
unit (shard 1/8)  failure
unit (shard 6/8)  failure
unit (shard 7/8)  failure
（其余 lint/typecheck/build/e2e/unit 2,3,4,5,8 均 success；原文 out/verify-r4-ci-run-51497128058.txt）
```

失败断言（本地 HEAD 复现 rc=1）：

- `lib/drive-plan-visible.test.js:248`（断言处 :254）— `✖ main()'s planned slice still carries the ceiling computeDeferred mirrors`
  （AssertionError，expected `/const planned = \[\.\.\.rescues, \.\.\.chosenRework, \.\.\.chosenOther\];/`）。
  复跑命令：`node --test --test-concurrency=1 --test-timeout=120000 lib/native-delivery-retirement.test.js lib/drive-plan-visible.test.js`
  → `tests 38 / pass 37 / fail 1`（`out/verify-r4-ci-failing-repro.txt`）。
- 快照 CI 日志另一条：`lib/native-delivery-retirement.test.js:43`（断言处 :44）—
  `✖ A3: mattermost module is deleted and active sources carry no mattermost text/import`
  （`true !== false`；本地 HEAD 已通过）。原文 `out/verify-r4-ci-run-51497128058-log-failed.txt`。
- 该失败文件属公开仓 CI 的 unit shards 红集，**不是本 change 的支付代码**，但它挡住「公开仓 CI 绿」。

快照树 vs HEAD（本轮实测 `out/verify-r4-snapshot-vs-head.txt`）：
`fd-payments` 树 `a98565d9` == 快照 `a98565d9`；`gateway` 树 `afcadec1` == 快照 `afcadec1`；
支付源码 blob 全同（`service.js fba64607`、`usage.js 115aa43c`、`ledger.js 2f7dc63e`、`split.js f3f94d0d`、
`reconcile.js 8bb234db`、`http-api.js 56bb436a`、`server.js c7aa7d12`、`gateway/market.js b18d66da`、
`lib/sub2api-admin.js 94a498fd` 等）；差异仅 `agent-runner/manager.js`（注释）与
`packages/facet-market/src/packs.js`（默认值）两处非支付逻辑。

**解除条件**：把上述失败断言修绿并让公开仓 `CI` 跑出 `success` run（记下 run id），
或把本 change 推成公开仓快照产出 `CI` success，然后用 §1 命令复核。

## 2. Acceptance — 15/15 真判点（本轮复跑）

```bash
$ node --test --test-concurrency=1 --test-timeout=120000 fd-payments/test/scenario-probes.test.mjs
ℹ tests 15 / pass 15 / fail 0 / duration_ms 1421.2   # rc=0；真 node:http + 真 loopback socket + 生产调用点检索
```

（原文 `out/verify-r4-scenario-probes.txt`；逐条表格见 `notes/verify-20261224-164909.md` §2。）

| # | Scenario | 真实判点 | 结论 |
|---|---|---|---|
| 1 | R1S1 收单不落在网关 | 网关契约只有一个动作 `adjustBalance` | PASS |
| 2 | R1S2 网关只认额度 | 回调抓包键恰为 `userId/amountUsd/operation/idempotencyKey` | PASS |
| 3 | R2S1 一本账可核平 | 真 socket 混合流 → `GET /reconcile` 通过 | PASS |
| 4 | R2S2 无平行账 | gateway 从 market_purchases 读收益 11 处；生产调用点 `packages/facet-market/src/market.js:305` | PASS（判点偏弱） |
| 5 | R3S1 回调重复不重复入账 | 真 socket ×3 重放 → 余额只加一次 | PASS |
| 6 | R3S2 金额不符不入账 | 真 socket 篡改金额 → 拒绝、余额不变、留痕 | PASS |
| 7 | R4S1 充入账后加额度 | 真 socket 充值 → 网关 `add` 等额 → 可用额度上升 | PASS |
| 8 | R4S2 退款反向冲减 | 真 socket 退款 → 反向流水 + 网关 `subtract` | PASS |
| 9 | R4S3 桥失败挂账不丢 | 网关失败 → pending 可见、对账仍平、重试补齐 | PASS |
| 10 | R5S1 业务线各自可查 | 同一本账按 dimension 聚合 | PASS |
| 11 | R5S2 市场分成守恒 | 账本内核守恒成立，但生产成交记不在该账本 | PASS（判点偏弱） |
| 12 | R6S1 模块只见账本 | `adjustBalance` 调用点仅 `lib/sub2api-admin.js:237` 定义处 | PASS |
| 13 | R6S2 渠道可替换不动下游 | 业务模块 import 渠道实现 = 0 | PASS |
| 14 | R7S1 渠道未配置不假支付 | 真 socket → 503 + 原因，钱包不入账 | PASS |
| 15 | R7S2 兑换码兜底 | 渠道全不可用时 `/redeem` 仍入账且重放不双记 | PASS |

补充复跑（本轮真实输出，均 rc=0）：`fd-payments/test/` **279/279**（`out/verify-r4-fd-payments-all.txt`）；
`test-market-revenue-share.mjs` 16/16；`test-platform-billing.mjs` 12/12；`test-unit-shard-coverage.mjs` 8/8；
`test-sub2api-usage.mjs` 11/11；`e2e-real-process.mjs` 16 步全过（真进程+真 TCP，
`out/verify-r4-e2e-real-process.txt`）；`openspec validate --strict` → valid（`out/verify-r4-openspec-strict.txt`）。

## 3. 核心流程 — N/A（如实）

`fd-payments` 无 Web 页面（`web/src/pages` 无 pay/wallet/topup/reconcile 页面、`App.tsx` 无对应路由、
`grep -rlE 'fd-payments' web/src` 为空）⇒ ego-browser 复用登录态录屏/截图无对象；
核心流程即 §2 的真进程 + 真 TCP 16 步 HTTP 全链路（真签名回调 → 入账 → 额度桥 → 扣减 → 分账 →
对账 → 退款 → 重放/金额不符 → 桥失败重试）。账本读面 `GET /wallet/alice`、`GET /reconcile/alice`
本轮真进程返回 200（alice 余额 4500、4 条流水、quota 两行 delivered）。

## 4. 环境门（未替代，保持 BLOCKED）

进程级凭据隔离 / 真服务+真网关 / 真 Postgres / 网关联调 / 独立仓独立部署 —— 解除条件见 tasks.md 对应条目原文。

## 5. 边界

未改功能代码、未勾 tasks、未 commit、未合并、未动生产 tag；本轮只写本文件、
`notes/verify-20261224-164909.md` 与 `tmp/tide-verify-repro/out/verify-r4-*`（及 regate 自动生成的
`notes/verify-<epoch>.md`）。

## 6. gate 复跑 — 结果见文末附录

（本文件不含通过判据字面量，避免子串误判。）

## 附录 — 本轮 regate 真实输出（2026-12-24 16:51 CST，rc=1）

```bash
$ node scripts/tide-regate.mjs bl-add-payment-ledger-infrastructure--verify \
    --role verifier --db /Users/chengsishi/.facet/tide.db
  ci branch point: recorded base d0dd1a1c4 drifted past the lane fork (not an ancestor of 400bad119); judging the true branch point 6634d0254
bl-add-payment-ledger-infrastructure--verify [running] → verdict block (missing: ci,acceptance)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit 400bad119 yet (nor for its pushed base 6634d0254) [base recomputed: d0dd1a1c4 → 6634d0254]
  acceptance: fail — 1 acceptance item(s) not pass: verify-verdict
  openspec: pass
  lint: pass
  review row: already block (round 1) — no duplicate filed
  blocked transition skipped: not_ready
REGATE_RC=1
```

原文：`tmp/tide-verify-repro/out/verify-r4-regate.txt`。gate 自动落盘门笔记：
`notes/verify-1798102276069.md`（verdict block）。

写完全部 notes 后复跑一次（16:52 CST，同命令，rc=1，结论不变）：
`verdict block (missing: ci,acceptance)`、`review row: already block (round 1) — no duplicate filed`、
`REGATE_RC=1`；原文 `tmp/tide-verify-repro/out/verify-r4-regate-final.txt`。

## 附录 B — 第 5 轮续跑复核（2026-12-24 16:56–16:59 CST）

HEAD 未变（仍 `400bad1190`，0 新提交），关键判点复跑结论不变：
指定提交 CI 查询仍 `[]`（no-run）；公开仓最新 CI `51497128058` 仍 `failure`（`out/verify-r5-ci-latest-runs.json`）；
本地失败断言复现 `tests 38 / pass 37 / fail 1`、rc=1（`out/verify-r5-ci-failing-repro.txt`，
`lib/drive-plan-visible.test.js:248`/`:254`）；acceptance probes 15/15 PASS（`out/verify-r5-scenario-probes.txt`）；
`openspec validate --strict` valid（`out/verify-r5-openspec-strict.txt`）。
本轮报告：`notes/verify-20261224-165926.md`；regate 输出 `out/verify-r5-regate-final.txt`。