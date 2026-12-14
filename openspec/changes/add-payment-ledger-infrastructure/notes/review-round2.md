# 审核记录 — add-payment-ledger-infrastructure（第 2 轮）

```
verdict: block
round: 2
at: 2026-12-12（Asia/Shanghai）
role: 审核岗（tide-reviewer）
wave: backlog-1797068868206-vx5he3
repo: /Users/chengsishi/finddata/paas-tide-drive-add-payment-le-wt
base: 506e06a7fb3f3fc993295d5c6a817c02e553c4ed（branch drive/add-payment-le，工作树）
前一轮：notes/review-round1.md（wave backlog-1797065143189-njion3，第 1 轮 block）
```

结论：**打回（block）**。第 1 轮点名的代码缺陷（find-04/05/06/07/08/09）已按证据修复，
本轮复跑确认；但三维里仍有两维给 block：

- **维度①spec 一致性：BLOCK**。`specs/payment-ledger/spec.md` 的 R6S1、R2S2、R5S2 三条 Scenario
  与最终文件内容不符（第 1 轮 find-01/find-02 的根因未动）。
- **维度②代码质量：BLOCK（一条 must-fix）**。排水探针在全账户失败与零账户两种状态下仍
  `ok:true`，告警读者只会看 `ok`，回填全坏也不会响。
- **维度③工作区四条：通过（workspace 四条）/ 不通过（persona 的验证链与闭环两条）**。
  只改点名文件、未跑全量、未合并、未 commit 均成立；但 CI 无 run、闭环无定时读者，
  见 §3。

「本地 201/201 绿」不是 CI 证据；下面每条都带 文件:行号 或 复跑命令。

## 0. 本机复跑（真实输出）

| 命令 | 结果 |
|---|---|
| `node --test fd-payments/test/` | `tests 201 / pass 201 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage.test.mjs` | `tests 23 / pass 23 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage-facade.test.mjs` | `tests 22 / pass 22 / fail 0` |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `node scripts/test-market-revenue-share.mjs` | `tests 14 / pass 14 / fail 0` |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid`，rc=0 |
| `node --check fd-payments/src/{usage,service,http-api,errors}.js` | 全部 ok |
| `node_modules/.bin/biome check`（6 个改动文件） | `Checked 6 files ... No fixes applied`（只有 biome.json schema 版本告警） |
| `node --test /tmp/tide-review-repro/race.test.mjs`（第 1 轮的并发复现） | 现在 `charged minor = 60 / balance = 940`，通过（第 1 轮是 85） |
| `node --test /tmp/tide-verify-repro/probes.test.mjs`（第 1 轮的三条假绿探针） | 3 条现在都因**旧缺陷已修**而红：`/usage/drain` → `ok:false`、`autostart:false` → `running:false, manual:true`、坏 accounts → `400` |

## 1. 维度①spec 一致性：逐条对拍

| Requirement（spec.md） | 结论 | 证据 |
|---|---|---|
| 业务财务独立于模型网关（:9-19） | 通过 | `channels/` 在 fd-payments 内；网关侧只收 `adjustBalance`（验收探针 R1S2） |
| 钱包账本作为唯一账本（:21-31） | **不通过** | 内核与对账通过；Scenario「无平行账」在生产市场路径不成立（find-02） |
| 收单以幂等回调入账（:33-43） | 通过 | `payment-callback.test.mjs` 21 例；KAT 钉验签 |
| 额度桥双向且隔离失败（:45-59） | 通过 | `quota-bridge.test.mjs`；验收探针 R4S1/R4S2 |
| 多业务分账同一账本（:61-71） | **不通过** | 分账内核守恒通过；Scenario「市场分成守恒…都记在同一账本」的生产路径未接（find-02） |
| 对外一个稳定接口，模块不直连渠道或网关（:73-83） | **不通过** | 4 个模块仍直调 `adjustBalance`，凭据在网关进程解析（find-01） |
| 渠道或资质缺失如实不可用（:85-95） | 通过 | `availability()` 双闸、HTTP 503、兑换码兜底 |

两条硬缺口（不是「本轮 diff 没碰」，是最终文件内容与 delta 的 MUST 不符）：

**block-1（R6S1）模块仍直调网关，凭据不在 fd-payments 内**
- `spec.md:75-79` 写「packs 与各业务模块 SHALL 只通过支付/账本服务的稳定接口记账与查询；
  MUST NOT 直接调用模型网关的余额调整。模型网关的 admin 凭据 SHALL 仅存在于支付/账本服务内」。
- 最终文件事实：
  - `gateway/market.js:262`（`const sub2api = () => deps.sub2api ?? createGatewayAdmin()`）、
    `:290`（买家 `adjustBalance subtract`）、`:449`（退款 `adjustBalance add`）；
  - `gateway/packs-internal-routes.js:149`（`createGatewayAdmin`）、`:162`（`adjustBalance subtract`）；
  - `gateway/packs.js:2716,3393,3425,3530,3798,3864`（6 处 admin 端口实例）；
  - `gateway/index.js:1255` 把 `registerMarketRoutes(app, …)` 挂在网关 app 上；
  - `fd-payments/src/gateway-admin.js:27-33` 的 `resolveGatewayAdminConfig` 默认
    `env = process.env`，读 `SUB2API_ADMIN_KEY` —— 模块跑在网关进程，凭据物理上就在
    fd-payments 之外。
- 这不是「尚未接线」的中间态：`fd-payments/test/credential-boundary.test.mjs` 的
  「口径不变量：市场成交的扣款/退款/余额闸逐条未动」**把** `gateway/market.js` 里的
  `operation: "subtract"/"add"`、`mkt_<rowId>` 键**钉成必须保持的契约**。测试与 delta
  的 MUST 直接互相矛盾，不能以「后续 §8.3 再改」记 pass。
- 复跑：`grep -rn "SUB2API_ADMIN_KEY\|SUB2API_MINT_KEY" server gateway agent-runner lib web`
  → 0 命中（只证明模块代码不写键名）；`node --test fd-payments/test/credential-boundary.test.mjs`
  → 5/5 绿（它把直调市场口径钉住）。

**block-2（R2S2 / R5S2）生产市场结算不进账本，第二本账还在**
- `spec.md:25-31` 要求「同一笔消费从任一业务面（部署闸/回合/MCP/市场）被查询…数值来自这本唯一账本」；
  `spec.md:61-71` 要求「市场成交的买家扣款、平台抽成、供应商挂账…都记在同一账本」。
- 最终文件事实：
  - `gateway/market.js:290`（买家 `subtract`）、`:449`（退款 `add`）直接改网关余额；
  - 结算状态落 SQLite `market_purchases`：`gateway/market.js:139-146`（`markSettled` / `markFailed`），
    供应商收益投影 `gateway/market.js:181`（`vendorEarnings`）——这就是第二本账；
  - `fd-payments/src/service.js:189` 的 `settleMarket`（分账内核）**生产调用者为 0**：
    `grep -rn "settleMarket\|/market/settle" server gateway agent-runner lib web` → 0 命中，
    只在 `fd-payments/src` 与 `fd-payments/test` 出现；
  - `scripts/test-market-revenue-share.mjs:96`（注入 `deps: { sub2api, shareRate: 0.3 }`）、
    `:192`（断言 `mkt_${purchaseRow.id}`）把这条旁路钉成「已验收契约」，本机 14/14 绿。
- 复跑：`node scripts/test-market-revenue-share.mjs` → `tests 14 / pass 14`；它越绿越证明旁路仍是主路径。

**block-3（tasks 自证未完成，辅助证据）**
- `tasks.md:34`（5.1）、`tasks.md:42`（6.3）、`tasks.md:62`（8.3）均为 `[ ]`；
  `tasks.md:18` 明确「本批只交付循环 + 探针面，**不宣布闭环**」。
- 这不是「勾选忘了」，是正文自述剩余项：5.1 写「结算仍在本进程直调 adjustBalance」，6.3 写
  「进程级不成立」。

## 2. 维度②代码质量（ponytail：每条都有可复现案例）

**What this change does:** 在 fd-payments 里补上 usage 回填的服务门面、HTTP 路由与排水探针，
把「读累计 → 算差额 → 写 consume」收进一条串行链 + 同一事务，并修第 1 轮点名的并发双扣、
探针假绿、入参静默吞掉、配置可换账本与台账数字/勾选问题。

**上一轮缺陷的闭环（复跑证据）**
- find-04 并发双扣：`/tmp/tide-review-repro/race.test.mjs` 现 `charged 60`（第 1 轮 85）；
  新增 `usage.test.mjs` 的「并发 run 25→60、consume 之和 == 60」与「事务不排队」两例。
- find-05 探针：未接线 `GET /usage/drain` → `ok:false`；`autostart:false` → `running:false,
  manual:true`；新鲜度 `stalled` 有测试。**但仍有残留，见 must-fix 1。**
- find-06 入参：`POST /usage/backfill {"accounts":"oops"}` → `400 invalid-argument`；拼错键
  `{"account":…}` → 400，不再回填全量。
- find-07 配置：`usage: { store: other }` / `dayoff` → 构造时 `invalid-argument`；异源
  `usageFeed` → 「拒绝第二本账」。
- find-08 台账：实际 `201/201`（§16 记 201，§15 的 195/177 已改 194/176）；5.1/6.3/8.3 改回未勾。
- find-09 delta 措辞：`spec.md:35` 已改为「SHOULD 复用；跨语言不可直接复用时 MAY 等价实现，
  MUST 用渠道 KAT 钉住」，`openspec validate --strict` 通过。

**Must fix**

1. **排水探针在全账户失败/零账户时仍绿**（`fd-payments/src/service.js:295-340`，`fd-payments/src/http-api.js:80-82`）
   - **What this is:** `startUsageDrain` 每轮跑 `feed.run()`，`run()` 把「单账户读端失败」
     记进 `results`（不抛），循环本身正常返回。
   - **Problem:** `usageDrainStatus()` 的 `ok` 只看 `wired && scheduled && reason===null`；
     `reason` 只看循环级 `lastError`。于是两种状态都 `ok:true`：
     - 读端对所有账户都抛错：`stats.failed=0`、`lastError=null`、`lastResult={attempted:1,recorded:0,skipped:1}`；
     - 账户表为空：`lastResult={attempted:0,recorded:0,skipped:0}`。
     注释又写「告警读者只看 ok 这一个字段」——回填全坏或没配账户，读者永远不响。
   - **复现**（仓库外，只 import 模块）：
     ```
     node --test /tmp/tide-review-repro/probe-ok.test.mjs
     all-fail lastResult= {"attempted":1,"recorded":0,"skipped":1} ok= true reason= null failed= 0
     zero-account lastResult= {"attempted":0,"recorded":0,"skipped":0} ok= true reason= null
     ```
   - **最小修法:** `run()` 的结果里分开记 `failed`（异常）与 `no-new-usage`；`ok` 追加
     `lastResult.attempted > 0` 且 `lastResult.failed < lastResult.attempted`；
     `attempted===0` 给 `reason:"no-accounts"`。测试：全失败/零账户两条必须 `ok:false`。

**Should fix**

2. **缺失的 `todayActualCost` 被当成 0**（`fd-payments/src/usage.js:95`、`:229`）
   - **What this is:** 回填与报告都走 `costToMinor(snapshot.todayActualCost ?? 0)`。
   - **Problem:** 读端返回 `{}`（上游字段改名/降级）或 `{todayActualCost: null}` 时，
     `cumulativeMinor=0`；回填记 `no-new-usage`，报告记 `matched`（applied=0 时）——把「读不到」
     兑现成「没花钱」，正是该文件自称最坏的一类假绿。
   - **Case:** `admin.readUserUsageToday` 返回 `{today_cost: 1.5}` → `usageReport` 的
     `cumulativeMinor` 是 0、`state` 是 `matched`（若账本 0），一整天 1.5 USD 的消费静默消失。
   - **Fix:** `todayActualCost` 必须是有限数（或数字字符串），缺失就抛 `invalid-argument`；
     显式 0 仍允许。两处共用一个小校验函数。

3. **多副本的「唯一约束兜底」说法不成立**（`fd-payments/src/usage.js:58-59`）
   - **What this is:** 注释称跨进程不变式归 store 的唯一约束兜底。
   - **Problem:** 唯一约束只在 `idempotency_key` 上，而键按「累计值」派生
     (`usage:<owner>:<day>:<累计分>`)。两个副本同一时刻读到 `applied=0`、累计分别是 25 与 60 →
     键不同，各写 25 与 60，钱包扣 85。串行链只保单进程；Postgres 事务也不阻止（两个事务都先
     读后写，钱包 UPDATE 只保证不超扣，不保证不双扣）。
   - **Case:** 两个 fd-payments 副本同时回填同一 owner/day（或 HTTP 回填与 drain 落在不同副本）。
   - **Fix:** 事务开头对钱包行 `SELECT ... FOR UPDATE`（或 `(owner,day)` advisory lock），再做
     「读已入账 → 算差额 → 写流水」；或把不变式写进 store 唯一键（`owner+day+累计` 不够，
     需要「day 只允许一个当前累计」的游标/锁）。

**Nice to have**

4. **`startUsageDrain` 第二次调用静默复用旧 handle**（`fd-payments/src/service.js:246`）
   - 已启动 60s 排水后，运维再调 `startUsageDrain({everyMs:5000})` 会原样返回旧 handle，
     节奏不变、无报错。建议：配置不同就抛 `invalid-argument`，或显式 `stop()` 后重建。

5. **`everyMs` 没有上限**（`fd-payments/src/service.js:232`）
   - `everyMs = 3_000_000_000`（> 2^31-1）时 Node 的 `setInterval` 溢出成 1ms，回填会把网关
     打成自己 DDoS 自己。建议拒绝 `> 2_147_483_647`。

## 3. 维度③四条硬约束

**卡片工作区四条**

- 只改点名文件：**通过**。`git status --porcelain` 的实现文件都在白名单内；唯一范围外是
  `.facet-acp-sessions.json`（+6 个 ACP 会话映射，17:58 由 runner 写入，非实现改动），
  照第 1 轮口径记录在案、不作 block 证据。notes/* 在 `openspec/changes/...` 白名单内。
- 未跑全量测试：**不算违规**。按本仓 AGENTS.md「单测别再本地跑全量」，本批跑
  `node --test fd-payments/test/` + `scripts/test-unit-shard-coverage.mjs`（8/8）。
- 未合并 main：**通过**。`git log --merges --oneline 506e06a7..HEAD` → 0 行。
- 未 commit：**通过**。`git rev-parse HEAD` 仍是 `506e06a7…`（= 基线），改动全在工作树。

**persona 四条（本 change 的判定面）**

- **① 判据在真实数据上触发（有负向对照）：部分满足。** 第 6 轮有 M1–M4 变异实验（删串行链 /
  探针恒 true / 删入参闸 / 放行异源 feed 各自判红），且新增测试含负例；但 usage 的上游形状
  （`{todayActualCost}`）仍只在假 fetch 上验过，真 sub2api 一次没跑（§8.2 环境门）。
  按 AGENTS.md「验证真实性」，消费上游真实形状的逻辑 MUST 真跑一次——这条如实记在环境门里。
- **② 验证链走到真正判定那一环（CI）：不满足。** `tide show bl-add-payment-ledger-infrastructure`
  的 gate 是 `{"id":"ci","status":"unknown","reason":"no CI run for commit 506e06a7f yet"}`；
  `gh run list --repo FindDataTechnology/platform --commit 506e06a7… --limit 5` → `[]`；
  `git ls-remote --heads origin drive/add-payment-le` → 空；`tasks.md:49` 7.3 未勾。本机绿测试不是 CI。
- **③ 闭环有探针与定时读者：不满足。** `startUsageDrain` 只交付循环与探针；
  `grep -rn "startUsageDrain"` 在 `fd-payments/src`、`fd-payments/test`、`scripts` 之外无命中——
  没有常驻进程/读者挂上；且探针本身有 must-fix 1 的假绿。`tasks.md:18` 也自述「不宣布闭环」。
- **④ 抓数据走爬虫平台：不适用**（本 change 无抓数据）。

## 4. 给下一轮的输入（按优先级）

1. **决定 R6/R2/R5 的交付面**（二选一，不能维持现状）：
   - 要么把 5 个模块的钱路真接到 fd-payments 的账本端点（`/debit`、`/market/settle`、`/wallet`），
     同批改 `scripts/test-market-revenue-share.mjs` 的 `deps.sub2api`/`mkt_` 钉法与
     `credential-boundary.test.mjs` 的市场口径 pin，并用 `gateway-port-market` 同形态的真路由用例
     证明语义不变；
   - 要么把 R2S2、R5S2、R6 三条 Requirement 从本 delta 拆到后续 change（delta 里不能留 MUST），
     本 change 只保留已交付的内核面。
2. 修 must-fix 1（探针在全失败/零账户仍绿），补两条 `ok:false` 用例。
3. 修 should-fix 2/3（缺失字段 → 抛；多副本锁）。
4. 环境门照旧：7.3 CI、8.1 真 Postgres、8.2 真 sub2api、8.4 独立部署与常驻读者——
   解除条件不变，`unknown` 永不算过。

## 5. 边界与留痕

- 未改任何 feature 代码、未勾任何 tasks 复选框、未 commit、未合并、未动生产 tag。
- 本轮新增/改动仅 notes 文件：`review.md`（本文件）、`review-round1.md`（第 1 轮原文保留）。
- 复现写在仓库外 `/tmp/tide-review-repro/`（probe-ok.test.mjs；第 1 轮的 race.test.mjs 原样复跑），
  只 import 仓库模块，不碰工作树。
- 本会话没有 `memory_write_page` 工具（tool_search 无该 MCP），因此 persona 要求的
  `tide/<wave>/review/<change>` 页**没写、也不假装写了**；本轮正式表态落在
  `tide review-state bl-add-payment-ledger-infrastructure--review --verdict fail --reasons "..."`
  写进 `wave_reviews` 的那一行（admit 的唯一读取入口）。
