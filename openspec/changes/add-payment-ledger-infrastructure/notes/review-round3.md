# 审核记录 — add-payment-ledger-infrastructure（第 3 轮）

```
verdict: block
round: 3
at: 2026-12-12（Asia/Shanghai）
role: 审核岗（tide-reviewer）
wave: backlog-1797080418622-ziyxfp
repo: /Users/chengsishi/finddata/paas-tide-drive-add-payment-le-wt
base: cf8ea6a2776353a9301952910128049212cb1cb8（branch drive/add-payment-le，改动全在工作树）
前一轮：notes/review-round2.md（wave backlog-1797068868206-vx5he3，第 2 轮 block）
```

结论：**打回（block）**。第 2 轮点名的三条代码缺陷（must-fix 1、should-fix 2/3）与两条
nice-to-have 已按 tasks §17 修复，本轮逐条复跑确认；但三维里仍有两维给 block：

- **维度① spec 一致性：BLOCK**。delta 的 R2S2 / R5S2 / R6S1 三条 Scenario 与最终文件内容不符
  （第 2 轮 block-1/block-2 的根因未动，delta 也没拆）。
- **维度② 代码质量：BLOCK（一条 must-fix + 一条 should-fix）**。聚合读面的默认日桶用 UTC，
  与 `dayOf`（网关时区）不一致，会在生产配置下报假 `backfill-pending`；全账户
  `no-usage-snapshot` 时排水探针仍 `ok:true`，且 `lastResult` 不暴露该原因。
- **维度③ 工作区四条：卡片四条通过；persona 四条里 ②验证链(CI) 与 ③闭环(定时读者) 不通过。**

「本地 207/207 绿」不是 CI 证据；下面每条都带 文件:行号 或 复跑命令。

## 0. 本机复跑（真实输出）

| 命令 | 结果 |
|---|---|
| `node --test fd-payments/test/` | `tests 207 / pass 207 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage.test.mjs` | `tests 25 / pass 25 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage-facade.test.mjs` | `tests 25 / pass 25 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/postgres-store.test.mjs` | `tests 28 / pass 28 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/credential-boundary.test.mjs` | `tests 7 / pass 7 / fail 0` |
| `node scripts/test-market-revenue-share.mjs` | `tests 14 / pass 14 / fail 0` |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 7 / fail 1`：`test file(s) that no lane runs: tmp/tide-verify-repro/probes.test.mjs` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid`，rc=0 |
| `./node_modules/.bin/biome check`（10 个改动文件） | `Checked 10 files ... No fixes applied`（只有 biome.json schema 版本告警） |
| `node --test tmp/tide-verify-repro/probes.test.mjs`（Scenario 验收探针） | `tests 15 / pass 12 / fail 3`：**R2S2 / R5S2 / R6S1 红** |
| `node --test /tmp/tide-review-repro/race.test.mjs`（第 1 轮并发复现） | `charged minor = 60  balance = 940`，通过（第 1 轮是 85） |

## 1. 维度① spec 一致性：逐条对拍

| Requirement（spec.md） | 结论 | 证据 |
|---|---|---|
| 业务财务独立于模型网关（:9-19） | 通过 | `channels/` 在 fd-payments 内；`fd-payments/src/gateway-contract.js` 只有 `adjustBalance`；验收探针 R1S1/R1S2 绿 |
| 钱包账本作为唯一账本（:21-31） | **不通过** | R2S1 绿；R2S2 红：`gateway/` 仍从 `market_purchases` 读收益，生产 `settleMarket` 调用点为 0 |
| 收单以幂等回调入账（:33-43） | 通过 | `payment-callback.test.mjs` 21 例；验收探针 R3S1/R3S2 绿 |
| 额度桥双向且隔离失败（:45-59） | 通过 | `quota-bridge.test.mjs`；验收探针 R4S1/R4S2/R4S3 绿 |
| 多业务分账同一账本（:61-71） | **不通过** | R5S1 绿（内核守恒）；R5S2 红：生产成交记不在该账本 |
| 对外一个稳定接口，模块不直连渠道或网关（:73-83） | **不通过** | R6S2 绿；R6S1 红：3 处生产模块仍直调 `adjustBalance` |
| 渠道或资质缺失如实不可用（:85-95） | 通过 | `availability()` 双闸、HTTP 503；验收探针 R7S1/R7S2 绿 |

**block-1（R6S1）模块仍直调网关余额，凭据不在 fd-payments 进程内**
- `spec.md:75-79` 写「packs 与各业务模块 SHALL 只通过支付/账本服务的稳定接口记账与查询；
  MUST NOT 直接调用模型网关的余额调整。模型网关的 admin 凭据 SHALL 仅存在于支付/账本服务内」。
- 最终文件事实（验收探针 R6S1 的原样输出）：
  ```
  [R6S1] 模块内 adjustBalance 调用点:
  gateway/market.js:290:        await sub2api().adjustBalance({
  gateway/market.js:449:        await sub2api().adjustBalance({
  gateway/packs-internal-routes.js:162:    await sub2api.adjustBalance({
  ```
  端点建法：`gateway/market.js:262`（`deps.sub2api ?? createGatewayAdmin()`）、
  `gateway/packs-internal-routes.js:149`（`createGatewayAdmin(deployConfig()?.sub2api)`）、
  `gateway/packs.js:2716 / 3393 / 3425 / 3530 / 3798 / 3864`（6 处 admin 端口实例）。
  市场路由挂在网关 app 上：`gateway/index.js:1255`（`registerMarketRoutes(app, …)`）。
  凭据解析：`fd-payments/src/gateway-admin.js:31` 默认 `env.SUB2API_ADMIN_KEY`，
  模块就跑在同一进程；`server/sub2api-usage.js:40` 也仍读 `env.SUB2API_ADMIN_KEY`（存在性）——
  与 tasks §13「不再读 admin 键的值」的表述不符（只读存在性，但键确实在模块进程里）。
- 这不是「尚未接线」的中间态：`fd-payments/test/credential-boundary.test.mjs:101-115`
  的「口径不变量」把 `operation: "subtract"/"add"`、`mkt_${row.id}` 钉成**必须保持**的契约，
  与 delta 的 MUST 直接互相矛盾。
- 复跑：`node --test tmp/tide-verify-repro/probes.test.mjs` → `R6S1` 红，断言
  「模块仍直连网关余额调整」。

**block-2（R2S2 / R5S2）生产市场结算不进账本，第二本账还在**
- `spec.md:29-31` 要求「同一笔消费从任一业务面…数值来自这本唯一账本」；
  `spec.md:69-71` 要求「买家扣款、平台抽成、供应商挂账…都记在同一账本」。
- 最终文件事实：
  - `gateway/market.js:139`（`markSettled`）、`:143`（`markFailed`）、`:181`（`vendorEarnings`）
    把成交状态与供应商收益留在 SQLite `market_purchases`；探针实测
    `[R2S2] gateway 从 market_purchases 读收益: 11 处`。
  - `fd-payments/src/service.js:189` 的 `settleMarket`（分账内核）生产调用者 0：
    `grep -rn "settleMarket" --include=*.js --include=*.mjs server gateway agent-runner lib web` → 空
    （只在 `fd-payments/src` 与 `fd-payments/test` 出现）。
  - `scripts/test-market-revenue-share.mjs:96`（注入 `deps: { sub2api, shareRate: 0.3 }`）、
    `:192` / `:258`（断言 `mkt_${…}`）把这条旁路钉成「已验收契约」，本机 14/14 绿。
- 复跑：`node --test tmp/tide-verify-repro/probes.test.mjs` → `R2S2` 红
  （「生产代码里应有 settleMarket 调用点（同一本账）」）、`R5S2` 红
  （「生产结算未调用 settleMarket（成交记仍只在 market_purchases），故『同一账本』不成立」）。

**block-3（tasks 自证未完成，辅助证据）**
- `tasks.md:34`（5.1）、`:42`（6.3）、`:62`（8.3）仍为 `[ ]`；`tasks.md:18` 自述
  「定时进程启动与告警读者随 §8.4…本批只交付循环 + 探针面，不宣布闭环」。
- 这不是「勾选忘了」：正文写明钱路未迁移、进程级凭据未收敛。

## 2. 维度② 代码质量（ponytail：每条都有可复现案例）

**What this change does:** 在 fd-payments 里补上 usage 回填的服务门面、HTTP 路由与排水探针，
把「读累计 → 算差额 → 写流水」收进一条串行链 + 同一事务（多副本再加 owner 级 advisory lock），
并修第 2 轮点名的探针假绿、缺失字段当 0、多副本双扣、`everyMs` 溢出与二次启动静默复用。

**上一轮缺陷的闭环（本轮复跑）**
- must-fix 1（探针全失败/零账户仍绿）：`/tmp/tide-review-repro/round3-probe.test.mjs` →
  `A all-fail: {"ok":false,"reason":"all-accounts-failed",…}`、
  `B zero-accounts: {"ok":false,"reason":"no-accounts",…}`。已修。
- should-fix 2（缺失字段当 0）：`E missing-field run: {"failed":1,"results":[{"code":"invalid-argument","reason":"snapshot.todayActualCost 缺失（快照键：today_cost）…"}]}`。已修。
- should-fix 3（多副本互斥）：`usage.test.mjs` 25/25 含「多副本互斥…取锁失败整笔回滚」；
  `postgres-store.test.mjs` 28/28 含「owner 级锁：事务内发 pg_advisory_xact_lock」。已修。
- nice 4/5（二次启动、`everyMs` 上界）：round3-probe F/G 通过（`G code: invalid-argument`）。已修。
- 第 1 轮并发双扣：`race.test.mjs` → `charged minor = 60  balance = 940`。仍绿。

**Must fix**

1. **聚合读面的默认日桶是 UTC，不是 `dayOf`（生产会报假 `backfill-pending`）**
   （`fd-payments/src/usage.js:253`，`fd-payments/src/service.js:213`，`fd-payments/src/http-api.js:85-92`）
   - **What this is:** `fail.drain` 按 `dayOf(clock())` 把 consume 记到 `usage:<网关日>`；
     而 `report()` 不传 `day` 时用 `utcDay(clock())` 选桶。`createUsageFeed` 知道 `dayOf`，
     却没把它传给 `report`。
   - **Problem:** 生产按模块自己的文档必须配成网关时区（`usage.js:31-32` 说 UTC 只是退路）。
     跨过 UTC 零点后的 8 小时里，`GET /usage/:owner` 不带 `?day=` 会查**昨天**的桶，
     把已经追平的账读成 `backfill-pending`。
   - **复现**（`node --test /tmp/tide-review-repro/day-bucket2.test.mjs`）：
     `clock = 2026-12-11T17:00Z`（CST 12-12 01:00）、`dayOf = "2026-12-12"`、
     账本已有 `usage:2026-12-12` 的 150 分 →
     `run recorded = 0 | report day = 2026-12-11 | applied = 0 | state = backfill-pending`。
     账本是对的，读面在报假警。
   - **Fix（最小）:** feed 里包一层
     `report: (args) => backfill.report({ ...args, day: args.day ?? dayOf(clock()) })`，
     并加一条非 UTC `dayOf` 的用例（现在 `usage-facade.test.mjs:480` 只在显式传 `day` 时测 matched）。
   - **If we skip it:** 运维每天有 8 小时看到「回填没追上」，会重复触发回填/误判账务。

**Should fix**

2. **全账户 `no-usage-snapshot` 时排水探针仍绿，且读面不暴露该原因**
   （`fd-payments/src/service.js:314-322` / `:391-410`，`fd-payments/src/usage.js:203` / `:227`）
   - **What this is:** `run()` 把网关返回 `null`（没有该账户）记成 `reason:"no-usage-snapshot"`，
     并单独数了 `noSnapshot`；但 `tick()` 的 `lastResult` 只抄了 `failed` 与 `noNewUsage`，
     `usageDrainStatus()` 的 `ok` 也只看 `attempted/ failed`。
   - **Problem:** 账户表里的 `gatewayUserId` 全部失效（用户在 sub2api 被删/重建、id 变了）时，
     每一轮都 `recorded=0`、`failed=0`，探针 `ok:true, reason:null`；告警读者只看 `ok`
     （`service.js:362` 的自述），于是该账户的真实用量永远不回填（网关侧照扣），没人被叫醒。
   - **复现**（`node --test /tmp/tide-review-repro/round3b-probe.test.mjs`）：
     `C: {"ok":true,"reason":null,"lastResult":{"attempted":1,"recorded":0,"skipped":1,"failed":0,"noNewUsage":0},"accountsFailed":0}`。
   - **Fix:** `lastResult` 带上 `noSnapshot`；`attempted>0 && noSnapshot===attempted` 给
     `reason:"no-usage-snapshot"`（`ok:false`），并补一条全 null 的用例。部分 null 保持绿。
   - **If we skip it:** 一次网关侧账户漂移就让消费回填静默停摆，账本少记的钱没有红灯。

**Nice to have**

3. **`POST /usage/backfill` 全账户失败仍返回 200**（`fd-payments/src/http-api.js:150-152`）
   - **What this is:** 路由只透传 `service.runUsageBackfill(body)`，不看 `failed/attempted`。
   - **Case:** `curl -f -XPOST /usage/backfill`（读端对所有账户都抛错）→ HTTP 200，
     body `{"attempted":1,"failed":1,…}`；只判状态码的脚本会记「成功」。
   - **Fix:** `failed === attempted && attempted > 0` 时回 502（或 207），body 原样保留。

**未发现**新的并发/事务/资金口径缺陷：本轮 diff 的串行链、事务内取锁、`tx` 透传、
`needsPush:false` 与回填幂等键均与测试一致；`store/memory.js:311` 的空操作锁与
`store/postgres.js:543` 的 `pg_advisory_xact_lock` 同签名，`bind()` 已把锁暴露给事务句柄。

## 3. 维度③ 四条硬约束

**卡片工作区四条**

- 只改点名文件：**通过**。`git status --porcelain` 的 13 个实现/台账文件全在白名单内；
  唯一范围外是 `.facet-acp-sessions.json`（runner 写的 ACP 会话映射，gate 已记
  `file-whitelist: pass, 1 path(s) outside derived scope — recorded, not blocking`）。
  `tmp/` 与 `openspec/changes/add-payment-ledger-infrastructure/` 也在白名单内。
- 未跑全量测试：**通过**。本批只跑 `fd-payments/test/`（207）与点名脚本，未跑仓级 5000+ 用例。
- 未合并 main：**通过**。`git log --merges --oneline cf8ea6a..HEAD` → 0 行；HEAD 仍是基线。
- 未 commit：**通过**。`git rev-parse HEAD` = `cf8ea6a27…`（= 基线），改动全在工作树。

**persona 四条（本 change 的判定面）**

- **① 判据在真实数据上触发（有负向对照）：部分满足。** 本轮有 M1–M5 变异实验记录，
  我复跑了负例（全失败/零账户/缺字段/锁失败）与 15 条 Scenario 验收探针（真 loopback socket）；
  但 usage 的上游真实形状（sub2api 真返回）仍只在假读端上验过（§8.2 环境门）。
- **② 验证链走到真正判定那一环（CI）：不满足。** `tide show bl-add-payment-ledger-infrastructure`
  → `gate: unknown … missing ci`；`gh run list --repo FindDataTechnology/platform --commit cf8ea6a27…`
  → 空；`git ls-remote --heads origin drive/add-payment-le` → 空；`tasks.md:49` 7.3 未勾。
  另外 `node scripts/test-unit-shard-coverage.mjs` 7/8：仓内遗留 `tmp/tide-verify-repro/probes.test.mjs`
  未登记车道，接 CI 后会先红在这一条。
- **③ 闭环有探针与定时读者：不满足。** 探针有（`service.js:369`、`http-api.js:80`），
  但 `startUsageDrain` 全仓只在 `fd-payments/test/usage-facade.test.mjs` 与定义处出现，
  没有任何常驻进程/读者挂上（`grep -rn "startUsageDrain"` 结果如此）；`tasks.md:18` 也自述
  「不宣布闭环」。加上 should-fix 2 的探针盲区，闭环判据不成立。
- **④ 抓数据走爬虫平台：不适用**（本 change 无抓数据）。

## 4. 给下一轮的输入（按优先级）

1. **R2S2 / R5S2 / R6S1 仍是同一道选择题，不能维持现状**（第 2 轮输入 1 未决）：
   - 要么把 5 个模块的钱路真接到账本端点（市场走 `/market/settle`、回合走 `/debit`），
     同批改 `scripts/test-market-revenue-share.mjs:96/:192/:258` 的 `deps.sub2api`/`mkt_` 钉法与
     `credential-boundary.test.mjs:101-115` 的口径 pin，并用真路由用例证明语义不变；
   - 要么把 R2S2、R5S2、R6 三条 Scenario 从本 delta 拆到后续 change（delta 里不能留 MUST），
     本 change 只保留已交付的内核面。
2. 修 must-fix 1（report 默认日桶走 `dayOf`），补非 UTC 用例。
3. 修 should-fix 2（全 `no-usage-snapshot` → 红；`lastResult` 暴露 `noSnapshot`）。
4. 环境门照旧：7.2 / 7.3 / 8.1 / 8.2 / 8.4 的解除条件不变，`unknown` 永不算过；
   接 CI 前把 `tmp/tide-verify-repro/probes.test.mjs` 移出仓或登记（它现在让覆盖闸 7/8）。
5. nice-to-have 3（`POST /usage/backfill` 全失败的状态码）可顺手。

## 5. 边界与留痕

- 未改任何 feature 代码、未勾任何 tasks 复选框、未 commit、未合并、未动生产 tag。
- 本轮只改 `notes/review.md`（round 1/2 原文分别保留在 `review-round1.md` / `review-round2.md`）。
- 复现写在仓库外 `/tmp/tide-review-repro/`（`round3-probe.test.mjs`、`round3b-probe.test.mjs`、
  `day-bucket2.test.mjs`、`race.test.mjs`；`probe-ok.test.mjs` 原样复跑，现已因旧缺陷修复而断言红）。
- 本会话没有 `memory_write_page`（tool_search 两次均无该 MCP），persona 要求的
  `tide/<wave>/review/<change>` 页**没写、也不假装写了**；本轮正式表态落在
  `tide review-state bl-add-payment-ledger-infrastructure--review --verdict fail --reasons "..."`
  写进 `wave_reviews` 的那一行（admit 的唯一读取入口）。
