# 审核记录 — add-payment-ledger-infrastructure

```
verdict: block
round: 1
at: 2026-12-12（Asia/Shanghai）
role: 审核岗（tide-reviewer）
wave: backlog-1797065143189-njion3
repo: /Users/chengsishi/finddata/paas-tide-drive-add-payment-le-wt
base: 506e06a7fb3f3fc993295d5c6a817c02e553c4ed（branch drive/add-payment-le，工作树）
```

结论：**打回**。三维里两维给出 block（spec 一致性、代码质量），四条硬约束里 ②③ 不满足。
下面的每条都带 文件:行号 或 复跑命令；实施者口述与 tasks.md 的勾选一律不作为证据。

## 0. 本机复跑（真实输出）

| 命令 | 结果 |
|---|---|
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage-facade.test.mjs` | `tests 18 / pass 18 / fail 0` |
| `node --test --test-concurrency=1 --test-timeout=60000 fd-payments/test/usage.test.mjs` | `tests 20 / pass 20 / fail 0` |
| `node --test fd-payments/test/` | `tests 194 / pass 194 / fail 0`（tasks.md:287 记的是 195，见 find-08） |
| `openspec validate add-payment-ledger-infrastructure --strict` | `Change 'add-payment-ledger-infrastructure' is valid`，rc=0 |
| `node scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `node --check`（6 个改动文件） | 全部 ok |
| `node scripts/test-market-revenue-share.mjs` | `tests 14 / pass 14 / fail 0`（它钉的正是「市场走 deps.sub2api」，见 find-02） |
| `node --test /tmp/tide-review-repro/race.test.mjs` | **fail**，见 find-04 |

白名单：改动全在卡片点名范围内，唯 `.facet-acp-sessions.json` 在范围外（ACP 会话簿记，-1/+1 行，非实现改动）——记录在案，不作 block 证据。

## 1. 维度① spec 一致性：逐条对拍

| Requirement（spec.md） | 结论 | 证据 |
|---|---|---|
| 业务财务独立于模型网关（:9-19） | 通过 | `channels/` 在 fd-payments 内；网关侧只有 `adjustBalance` 契约（`gateway-contract.js`） |
| 钱包账本作为唯一账本（:21-31） | **部分不通过** | 内核与对账通过；Scenario「无平行账」在生产市场路径不成立（find-02） |
| 收单以幂等回调入账（:33-43） | 通过 | `payment-callback.test.mjs` 七条负例；KAT 钉验签 |
| 额度桥双向且隔离失败（:45-59） | 通过 | `quota-bridge.test.mjs`：挂账同行落库、重试同幂等键、账本写失败时网关 0 调用 |
| 多业务分账同一账本（:61-71） | **部分不通过** | 分账内核+守恒测试通过；Scenario「市场分成守恒…都记在同一账本」的生产路径未接（find-02） |
| 对外一个稳定接口，模块不直连渠道或网关（:73-83） | **不通过** | 4 个模块仍直调 `adjustBalance`，凭据在网关进程解析（find-01） |
| 渠道或资质缺失如实不可用（:85-95） | 通过 | `availability()` 双闸、HTTP 503、兑换码兜底 |

两条硬缺口（不是「本轮 diff 没碰」，是最终文件内容与 delta 的 MUST 不符）：

- **find-01（block）R6**：`spec.md:75` 写「MUST NOT 直接调用模型网关的余额调整」「admin 凭据 SHALL 仅存在于支付/账本服务内」。事实是模块进程里就地建端口并直调：
  `gateway/market.js:22`（import）、`:262`（`createGatewayAdmin()`）、`:290`、`:449`（`adjustBalance`）；
  `gateway/packs.js:2716`、`:3393`（billing 读面）、`:3425`、`:3530`、`:3798`、`:3864`；
  `gateway/packs-internal-routes.js:149`、`:162`；
  `server/turn-pricing.js:26`、`:30`。
  凭据解析在 `fd-payments/src/gateway-admin.js:27-33`，读的是本进程 `process.env.SUB2API_ADMIN_KEY`。
  具体状态：网关进程若配了 `SUB2API_ADMIN_KEY`（市场/部署闸要能工作就必须配），凭据就存在于 fd-payments 之外的进程；若不配，`/api/market` 结算直接 502。两条路都不满足 MUST。
  生产挂载证据：`gateway/index.js:1255` 把 `registerMarketRoutes` 挂在网关 app 上。
- **find-02（block）R2 无平行账 / R5 市场成交同一账本**：生产市场结算在 `gateway/market.js:290`（买家 `subtract`）+ `gateway/market.js:449`（退款 `add`）直接改网关余额，分账数字落在 `registry.market`，fd-payments 账本**一行都不落**。
  `service.settleMarket` 的生产调用者为 0：`grep -rn "settleMarket\|/market/settle" --include=*.js --include=*.mjs .`（排除 node_modules）只命中 `fd-payments/test/*`、`fd-payments/src/{service,http-api,split}.js`，没有任何 `server/`、`gateway/` 调用。
  `scripts/test-market-revenue-share.mjs:53`、`:192`、`:258` 还把 `deps.sub2api` 与 `mkt_<rowId>` 幂等键钉成「已验收契约」——本机 14/14 绿，证明这条旁路仍是被承认的主路径。

## 2. 维度② 代码质量（ponytail：每条都有可复现案例）

### Must fix

**find-04 并发回填把同一段用量扣两次**（`fd-payments/src/usage.js:77-97`、`fd-payments/src/service.js:252-276`、`fd-payments/src/http-api.js:150-152`）
- **是什么**：usage 回填先读「账本里这天已入账多少」（`appliedMinor`），再算差额 `ledger.debit`；两步不在一个原子步里。
- **问题**：两个回填同时跑时，都读到 `applied=0`，于是各写一笔（幂等键按各自累计值派生，天然不冲突），钱包被扣两次。in-flight 闸只包住 `startUsageDrain().tick()`，`POST /usage/backfill` 完全无锁。
- **复现**（`/tmp/tide-review-repro/race.test.mjs`，只 import 仓库模块，不改代码）：
  ```
  node --test /tmp/tide-review-repro/race.test.mjs
  run A … deltaMinor 25（appliedMinor 0）
  run B … deltaMinor 60（appliedMinor 0）
  consume entries 25@usage:alice:2023-11-14:25, 60@usage:alice:2023-11-14:60
  charged minor = 85  balance = 915
  ✖ AssertionError [ERR_ASSERTION]: wallet must be charged 60 cents once; charged 85
    85 !== 60
  ```
- **触发条件**：一次 drain tick 与一次手动 `POST /usage/backfill` 重叠，或未来两个副本各跑 drain。网关累计在这两次读之间前进（正常现象）就会多扣。
- **最小修法**：把 `run()`（含 `ingest`）串行化到 feed 级的单条 promise 链，让 tick 与 HTTP 回填共用一个锁；或把「读已入账 + 写差额」折进 store 事务并带前置条件。测试：两个并发 run，累计 25→60，断言 consume 之和 == 60。

### Should fix

**find-05 探针两条假绿**（`fd-payments/src/http-api.js:80-82`、`fd-payments/src/service.js:295-299`）
- 未接线时 `GET /usage/drain` 仍返回顶层 `ok:true`。实测：`200 {"ok":true,"wired":false,"running":false,"reason":"drain-not-started"}`。只看 `ok` 的告警读者会把「根本没接」当绿。
- `autostart:false` 时没有任何 timer，但 `usageDrainStatus()` 返回 `running:true`，且 `ticks:0 / lastAt:null`。实测：`{"wired":true,"running":true,…,"ticks":0,"lastAt":null}`。读者无法把「手工驱动」与「定时在跑」分开，也无法判停滞。
- 修法：`ok` 由 `wired` 派生；`running` 用 `Boolean(timer)`；把 `lastAt` 的新鲜度写进读者判据。

**find-06 回填入参静默吞掉**（`fd-payments/src/usage.js:247-251`）
- `POST /usage/backfill {"accounts":"oops"}` → `200 {"attempted":0,"recorded":0,"skipped":0,"results":[]}`，钱包 1000 不动。运维会把它读成「今天没量」，而不是「参数写错了」。
- 字段名写错（`{"account":[…]}`）被整体忽略，转而跑**全量配置账户**（实测 `attempted:1`，alice 被扣 25）——用户以为只补一个账户。
- 修法：`accounts` 非数组直接 `invalid-argument`；未知顶层键拒绝或至少回显。

**find-07 「一本账」可被配置破坏**（`fd-payments/src/service.js:48`）
- 注释写「只允许一本账」，实现是 `createUsageFeed({ store, ledger, clock, ...usageConfig })`，`usageConfig` 能覆盖 `store`/`ledger`。
- 具体状态：组合根传 `usage: { store: otherStore }`（复制配置时很容易发生）→ consume 落到另一本 store；`GET /wallet/:owner` 与 `/reconcile/:owner` 用的是服务自己的 store，看不到这笔消费，余额与流水「对得上」但用户已被扣钱。
- 修法：只挑已知键（`readUsage/admin/accounts/dayOf/clock`），或断言传进来的 store/ledger 与服务同源。

**find-08 台账数字不实**（`openspec/changes/add-payment-ledger-infrastructure/tasks.md:287`）
- 记 `tests 195 / pass 195`；本机 `node --test fd-payments/test/` 实际 `tests 194 / pass 194`（§14 记 176，+18 = 194，不是 177+18）。
- 同类问题：`tasks.md:34` 5.1 勾 [x] 却自述「未做…账本级的 MUST NOT 随 §8.3/§8.4 抽仓时一起改」，而 `tasks.md:62` 的 §8.3 也勾了 [x]。勾选与正文互相矛盾，admit/下一轮无法据此判断范围。

**find-09 收单协议措辞与 delta 不符**（`openspec/changes/.../specs/payment-ledger/spec.md:35`、`fd-payments/src/channels/epay.js`）
- delta 写「MUST NOT 手写支付协议细节」，实现是自写 epay MD5 验签（`tasks.md:23` 自述「等价状态机，非同源代码」）。
- 不要求改代码（跨语言 vendoring Go 不现实，KAT 是合理替代），但**delta 必须改措辞**（「等价实现 + 渠道文档 KAT」），否则 archive 时这条 MUST 永远对不上。

## 3. 维度③ 四条硬约束

**卡片口径（工作区四条）**

- 只改点名文件：通过（唯一越界 `.facet-acp-sessions.json` 是 ACP 会话簿记，非实现改动，已在上文记录）。
- 未跑全量测试：**不算违规**。本仓 AGENTS.md 明令「单测别再本地跑全量」，本批按 `node --test fd-payments/test/` + `scripts/test-unit-shard-coverage.mjs` 跑，后者 8/8 绿。
- 未合并 main：`git log --merges --oneline 506e06a7..HEAD` = 0 行。
- 未 commit：`git rev-parse HEAD` 仍是 `506e06a7…`（基线），改动全在工作树。

**persona 口径（判据/验证链/闭环/抓数据）**

- **① 判据在真实数据上触发**：部分满足。变异实验 M1–M4 有负向对照（§15 记录，且 M3/M4 是变异逼出来补的用例）；但 usage 的上游形状（`{todayActualCost}`）只在假 fetch 上验过，真 sub2api 一次没跑（§8.2 环境门）。按本仓 AGENTS.md「验证真实性」，消费上游真实形状的逻辑 MUST 真跑一次——这条没做到，如实记在环境门里。
- **② 验证链走到判定环节**：**不满足**。`tide show bl-add-payment-ledger-infrastructure` 的 gate 是 `{"id":"ci","status":"unknown","reason":"no CI run for commit 506e06a7f yet"}`；`tasks.md:49` 7.3 未勾。本机绿测试不是 CI 证据。
- **③ 闭环有探针与定时读者**：**不满足**。`startUsageDrain` 只有循环与探针（`service.js:229`、`:295`），没有任何常驻进程/读者挂上（tasks.md:18 自述「不宣布闭环」）；且探针本身有 find-05 两条假绿。
- **④ 抓数据走爬虫平台**：不适用（本 change 无抓数据）。

## 4. 给下一轮的输入（按优先级）

1. 修 find-04（并发双扣），补一条「两个并发 run，累计 25→60，consume 之和 == 60」的用例。
2. 决定 R6/R2/R5 的交付面：要么把 5 个模块的钱路真接到 `fd-payments` 账本端点（然后删掉 `scripts/test-market-revenue-share.mjs` 里 `deps.sub2api` 的钉法），要么把这三条 Requirement 从本 delta 拆到后续 change——现状是 delta 的 MUST 与代码不符，不能按 pass 记账。
3. 修 tasks.md 的勾选自相矛盾（:34 vs :62）与数字（:287）。
4. 修 find-05/06/07，改 find-09 的 delta 措辞。
5. 环境门照旧：CI（7.3）、真 sub2api（8.2）、真 Postgres（8.1）、独立部署与常驻读者（8.4）——解除条件不变。

## 5. 边界与留痕

- 未改任何 feature 代码、未勾任何 tasks 复选框、未 commit、未合并、未动生产 tag。本文件是唯一新增。
- 反证用例写在 `/tmp/tide-review-repro/`（仓库外），只 import 仓库模块，不碰工作树。
- 本会话没有 `memory_write_page` 工具（tool_search 无该 MCP），所以 persona 要求的 `tide/<wave>/review/<change>` 页**没写、也不假装写了**；本轮的正式表态落在 `tide review-state` 写进 `wave_reviews` 的那一行（admit 的唯一读取入口）。
