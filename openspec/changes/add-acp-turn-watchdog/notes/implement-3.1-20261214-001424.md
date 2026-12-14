# Implementer report — bl-add-acp-turn-watchdog--3.1

- card: `bl-add-acp-turn-watchdog--3.1`（wave `backlog-1797177771714-gv0iwf`）
- branch: `drive/add-acp-turn-w`
- base: `90e407b35251eb1f687419f6e578d2645db440d0`
- verdict: **3.1 实现完成；两条 gate 判据在本工作树真跑通过**。一处规格措辞与仓内闭集冲突（见 §4），
  一处验证项受白名单限制无法入库（见 §5）。

## 1. 改了什么（只动白名单两文件）

### `server/tide-convergence.js`

- `:283` `settleReasonLabel` 加 `turn_stalled` 一行人读文案
  （「回合停摆（代理静默超阈值，已取消；不是回合超时，也不重试）」）。
- `:302-370` 新增四个纯件（无 IO，可被 `node --test` 直接钉）：
  - `TURN_STALLED_CODE` — 与 `agent-runner/harness/acp.js` 同一拼写，单一真源。
  - `turnFailureOf(stdout)` — 自 stdout **末尾**反扫 `{ok:false, error:{code, message, stalled?}}`。
    数字 code（dsh 的 `-32005`）原样保留；无 code 回退 `TURN_FAILED`；解析不了返回 null。
  - `isTurnStalled(failure)` — **只认 code**，不做文本匹配（文本正则正是 D4 要拆掉的那条旧路）。
  - `turnStallDetailOf(failure)` — 规格点名的 `reason/silentMs/lastUpdate` + 顺带
    `thresholdMs/pulses/cancelled`；缺字段留 `null`，不编数。

### `scripts/tide-run-backlog.mjs`

- `:3412-3428` 失败分支（`turn.code !== 0`）**先读结构化 code**：`turnFailureOf(turn.stdout)` →
  `isTurnStalled` 命中即走 stall 路径并 `throw`，`envKillByText/envKillByStructure` 在这条路径上
  不被求值（不是「判成非 env」再靠后续分支，而是根本走不到）；其他 code 逐字节走既有判定。
- `:2116-2160` 新导出 `settleTurnStalledTask({taskId, attempt, failure, exitCode, settle, record, log})`：
  写 `task.turn_stalled` 事件（`detail` = code/reason/silentMs/lastUpdate/thresholdMs/pulses/
  cancelled/exitCode/label）→ 落结算 → 返回待抛的结构化错误。`settle`/`record` 注入，理由同
  `roleProductGateOf` 的读者注入（台账模块是 `main()` 里的动态 import，打包成单文件时不能顶层加载）。

**结算层归属（这是 3.1 唯一需要解释的设计点）**：台账终态词表是闭集
（`lib/turn-claim.js:35`；`scripts/test-turn-claim.mjs:84` 用 `deepEqual` 钉死 7 个词），
`reasonOf()`（`server/tide-dispatch.js:149`）也没有 stall 分支。所以照 `turn_timeout` 的**同一层**
记（`server/tide-dispatch.js:661-694` 是它的实现）：终态词 `incomplete`（ready、可重跑、
`countsAsFailure=false`）+ evidence `turnOutcome:'turn_stalled'` + `label`。
先结算再抛：claim 只关一次，dispatch 的迟到结算落 `claim_not_active`（`lib/wave-ledger.js`
`settleTask` 的既有 no-op）；`err.interrupted=true` 只在「我这次结算没落」时兜底，保证兜底
也落在非失败族（`failed` 会把一次停摆算成卡的失败）。

## 2. 验收判据（命令原文 + 真实输出）

### 2.1 `node --test server/tide-convergence.test.js` → **exit 0**

```
ℹ tests 18
ℹ suites 0
ℹ pass 18
ℹ fail 0
ℹ duration_ms 881.149417
```

（node v26.13.0。**node v20.20.2 下该文件 SIGSEGV**：本机默认 PATH 上的 node 20 加载不了
`better-sqlite3`（仓 `engines.node >= 22`，CI 用 25），`node -e "require('better-sqlite3')"`
直接 `Segmentation fault: 11` exit 139。改前同样崩——不是本条引入。）

### 2.2 `node -e "…turn_stalled / task.turn_stalled / settleReasonLabel…"` → **exit 0**（无输出即通过）

## 3. 行为验证（真跑，不是字符串 grep）

/out-of-tree 脚本 `/tmp/verify-31.mjs`（不属仓内文件，不提交）12/12：

```
PASS  A1 real stall envelope → code + stalled payload
PASS  A2 negative control: ACP_ERROR envelope is NOT a stall
PASS  A3 no envelope → null (old facet / crash before the line)
PASS  A4 numeric JSON-RPC code survives (dsh -32005 is a real code)
PASS  A5 missing code falls back to TURN_FAILED; envelope found above trailing noise
PASS  A6 labels: turn_stalled has a line, existing labels unchanged, absent → null
PASS  A7 detail keeps absent fields null instead of inventing them
PASS  B1 stalled turn lands ready (incomplete), never failed
PASS  B2 settle evidence carries turnOutcome=turn_stalled + label
PASS  B3 task.settled reason is incomplete (turn_timeout layer), not failed
PASS  B4 task.turn_stalled event exists with reason/silentMs/lastUpdate
PASS  B5 negative control: a non-stall error keeps the pre-change settle (failed)
12/12 checks passed
```

B 组是**真台账**：临时 `fleets.db` + 真 `configureWaveLedgerDb/createWave/registerTideCard/
offerTask/dispatchTask`，runner 侧按 3.1 的实序调 `settleTurnStalledTask` 再抛。实测行：

```
status: ready
evidenceRef: {"runner":"facet-chat","attempt":1,"turnOutcome":"turn_stalled","code":"TURN_STALLED",
  "stalled":{"reason":"stall","silentMs":203,"lastUpdate":null,"thresholdMs":200,"pulses":0,
  "cancelled":true,"message":"m"},
  "label":"回合停摆（代理静默超阈值，已取消；不是回合超时，也不重试）","error":"m"}
outcome: {"stage":"run","reason":"interrupted","ok":false}
events: task.created, task.transition×2, task.claimed, task.transition, task.turn_stalled,
        task.transition, task.settled      ← 只有一个 task.settled（迟到结算确实 no-op）
```

相邻回归（都单文件跑，未跑全量）：

| 套件 | 结果 |
|---|---|
| `node --test server/tide-dispatch.test.js` | 14/14 pass |
| `node --test lib/task-ledger.test.js` | 17/17 pass |
| `node scripts/test-auto-regate.mjs` | 8/8 pass |
| `node scripts/test-steward-probe.mjs` | 16/16 pass |
| `node scripts/test-tide-whitelist-derive.mjs` | 3/3 pass |

## 4. 报回调度岗：规格措辞 vs 仓内闭集（`spec 歧义`，归 `criterion-must-fire-on-real-data`）

- 事实：spec `acp-turn-watchdog#ADDED 回合必须…settle reason` 段与 tasks 3.1 写的是
  「settle reason `turn_stalled`」；但 `turn_timeout` 自己也不是台账终态词
  （它在 `server/tide-dispatch.js:567/677/685` 是 `lastVerdict.reason` + `stage` +
  `evidence.turnOutcome`）。要真把 `turn_stalled` 写成终态词，必须改
  `lib/turn-claim.js:35` 的闭集，而 `scripts/test-turn-claim.mjs:84` 把它钉成 `deepEqual` —— 必红，
  且与 proposal「不改 TASK_TRANSITIONS / 不动状态机」冲突。
- 我的处置：按与 `turn_timeout` **完全同层**记（`incomplete` + `evidence.turnOutcome='turn_stalled'`
  + `label` + `task.turn_stalled` 事件）。读面要的「能区分静默与干得久」在证据里成立。
- 若要「终态词就叫 turn_stalled」：需主理人单开一条 change 扩 `TERMINAL_REASONS` +
  改 `scripts/test-turn-claim.mjs` 的断言（同时要回答 `deriveClaimState` / `countsAsFailure`
  对新词的口径）。本卡不自行拍板。

## 5. 报回调度岗：一条验证项受白名单限制（`subproject-task` 邻近）

- tasks 3.1 末句要求「新用例覆盖『TURN_STALLED 不重试 / ACP_ERROR 仍重试』两臂」。
  本卡白名单只有 `scripts/tide-run-backlog.mjs` 与 `server/tide-convergence.js`，
  `server/tide-convergence.test.js` 不在其中 → 用例无法入库，只能在 /tmp 真跑（§3，A2/B5 就是这两臂）。
- 解除条件：给一张持有 `server/tide-convergence.test.js`（或 `test/` 目录）的卡，把 §3 的 A1-A7/B1-B5
  落成正式用例。在那之前，CI 不会保护这两臂。

## 6. 本卡不做的事

- 未 `git commit`、未 push（按卡面纪律由 Tide 提交）。
- 未合并 main、未动生产 tag、未跑全量测试（本机 8GB，全量交 CI）。
- 未改白名单外任何源文件；工作树里 `agent-runner/harness/acp.js`、`agent-runner/acp-task-runner.js`、
  `facet/cli/facet.js`、`test/acp-turn-watchdog.test.mjs` 等脏文件仍归 1.1/1.2/1.3/2.1（2.1 的 note 已报过
  同一批 `outside_whitelist` / `pre_existing_dirt` 交付风险），本卡原样未碰。
