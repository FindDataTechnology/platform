# tide-budget-enforcement 4.x 验收证据

日期：2026-12-11（Asia/Shanghai）。本轮只做 4.1 / 4.2（夹具，环境门不勾）/ 4.3。
生产代码零改动——1.x–3.x 的接线已在 `scripts/tide-run-backlog.mjs:773-928` 与既有测试里。

## 复跑（2026-12-11 18:2x，归档后）

归档把 notes/ 挪深了一级（`openspec/changes/tide-budget-enforcement/notes/` →
`openspec/changes/archive/2026-12-11-tide-budget-enforcement/notes/`）。两个夹具原先用
`path.resolve(HERE, "../../../..")` 数层级，归档后指到 `openspec/` 而非仓库根，
`node --test 4.2-…` 直接 `ERR_MODULE_NOT_FOUND`。已改为向上找到含 `lib/wave-ledger.js`
与 `package.json` 的仓库根（`findRepo`），位置无关。修完两个夹具都重跑过：

| 夹具 | 命令 | 结果 |
|---|---|---|
| 4.1 真派发 | `node …/notes/4.1-real-dispatch.mjs` | exit 0，`4.1 PASS — live +1/-1 matches session_budget`（9.9s） |
| 4.2 并发 | `node --test …/notes/4.2-concurrency-fixture.test.mjs` | 1/1 pass（9.4s），`live=2 == sqlLive=2`，两条行一路径一条 |

两侧子进程 `tide-run-backlog` 都以 exit 1 收尾：fixture 的 tasks.md 复选框没人勾 →
run-backlog 的 `finish(...)` 按「还有任务未完成」返回 1。预算契约（OPEN→CLOSED）不受影响，
断言只看 `session_budget` 与 `tide budget status`。

## 4.1 真派发一次（隔离台账）

命令（可复跑）：

```bash
node openspec/changes/archive/2026-12-11-tide-budget-enforcement/notes/4.1-real-dispatch.mjs
```

脚本做的事：建一个 /tmp fixture 仓库（change `budget-4-1-fixture`，1 条任务），
在**隔离** `FACET_HOME` 与 `--db /tmp/.../tide.db` 下真跑
`scripts/tide-run-backlog.mjs --changes budget-4-1-fixture --harness doubao --limit 1 --allow-in-flight --no-role`；
`FACET_BIN` 是假 harness（睡 9s + 留下一个真 commit），所以 turn 期间能采到 OPEN 行。
共享 `~/.facet/tide.db` 全程未被打开写入（只读快照见下）。

基线：先种 2 条 live + 5 条窗口内已闭行（复刻操作员记录的 shared 台账形态
`2 live / 7 opened-in-window / 0 children`），使 +1/-1 在非空 `live` 上可观测。
原始输出：`4.1-budget-status.txt`、`4.1-session-budget.txt`、`4.1-dispatch.log`、`4.1-summary.json`。

| 时点 | tide budget 读数 | live |
|---|---|---|
| pristine（刚建库） | free=7 perHourRemaining=20 childrenRemaining=4 | 0 |
| before（种完基线） | free=5 perHourRemaining=13 childrenRemaining=4 | 2 |
| during（任务行 OPEN） | **free=4** perHourRemaining=12 childrenRemaining=4 | **3（+1）** |
| after（任务行 CLOSED） | **free=5** perHourRemaining=12 childrenRemaining=4 | **2（-1）** |

`session_budget` 实表（同一行，`4.1-session-budget.txt`）：

```
backlog:backlog-…:task:bl-budget-4-1-fixture:…  task=bl-budget-4-1-fixture
  parent=backlog:backlog-…  agent=doubao
  opened=2026-12-11T10:15:34.311Z  closed=2026-12-11T10:15:43.506Z
open now: 2（= 基线那两条）; refusals: []
```

结论：live **2→3→2（+1/-1）**，与 `session_budget` 行 open→closed 逐项一致；agent=`doubao`（解析出的 harness 名）；
无拒绝行。`perHourRemaining` 13→12 是一次性窗口计数（`opened_at > now-window`，关会话不退窗口额度，design 语义如此），
`childrenRemaining` 只数默认 manager 父会话的子行，本路径 parent 是 `backlog:<waveId>`，所以不变。

共享台账只读快照：`4.1-shared-db-readonly.json`（`readonly:true`，当时 free=5 / live=2 / children=0，
与操作员记录的 `free=5 … childrenRemaining=4` 同形；`perHourRemaining` 随小时窗漂移为 11）。
所有命令都带显式 `--db /tmp/...`，没有代码路径打开 `~/.facet/tide.db`。

## 4.2 conductor × run-backlog 进程级并发（辅助证据；任务保持未勾）

命令（可复跑）：

```bash
node --test openspec/changes/archive/2026-12-11-tide-budget-enforcement/notes/4.2-concurrency-fixture.test.mjs
```

一条真 `tide-run-backlog.mjs` 进程 + 本进程内真 `runConductorRound`（`server/tide-conductor.js`）
同写一个 sqlite 台账；两边假 turn 各持有 ~9s，重叠窗口内采样。原始输出：
`4.2-concurrency-fixture.log`、`4.2-concurrency-snapshot.json`。

结果（PASS）：

```json
{
  "live": 2,
  "sqlLive": 2,
  "openRows": [
    { "taskId": "bl-budget-4-2-fixture", "agent": "doubao" },
    { "taskId": "task-4-2-conductor", "agent": "tide-worker" }
  ],
  "cliStatus": "tide budget: free=5 perHourRemaining=18 childrenRemaining=3 … refusals: (none)",
  "backlogRowSeenByConductorProcess": true,
  "conductorRowSeenByBacklogDbFile": true
}
```

即：`sessionBudgetStatus().live` == `SELECT COUNT(*) FROM session_budget WHERE closed_at IS NULL`
== 2，两条行分别来自两条路径（`doubao` / `tide-worker`）——同表同谓词；收尾后 live=0、两行全 closed、
零拒绝，`round.dispatched=1`。

**4.2 在 tasks.md 保持未勾**：板侧判定为环境门（需真机 / 真 harness 的双路径并发）。
本夹具只是证明本地聚合口径的辅助证据，不作为验收。解除条件：在有真 facet/ACP 的机器上，
同时跑一轮 conductor round 与一次 `tide dispatch`（同一 `--db`），断言 `tide budget status` 的 live
等于两路径在跑会话数、且收尾后归零。

## 4.3 validate + 归档

```text
$ openspec validate tide-budget-enforcement --strict
Change 'tide-budget-enforcement' is valid          # exit 0（4.3-validate-strict.txt）

$ openspec archive tide-budget-enforcement --yes
Task status: 8/9 tasks
Warning: 1 incomplete task(s) found. Continuing due to --yes flag.
Specs to update:
  tide-budget-parity: create
  + 5 added
Change 'tide-budget-enforcement' archived as '2026-12-11-tide-budget-enforcement'.
```

归档后复验（归档后 `openspec validate --strict` 单跑只说 "Nothing to validate"，按 item 验才有效）：

```text
$ openspec validate tide-budget-parity --type spec --strict
Specification 'tide-budget-parity' is valid        # exit 0（4.3-validate-strict.txt 末段）
```

（`openspec validate --specs --strict` 全仓 238 passed / 223 failed 是基线存量，与本 change 无关。）

- 主 specs：`openspec/specs/tide-budget-parity/spec.md`（5 条 Requirement，Purpose 保留）。
- 归档目录：`openspec/changes/archive/2026-12-11-tide-budget-enforcement/`。
- 备份：`/tmp/tide-budget-enforcement-backup-20261211-181637`（整目录，归档前）；
  `notes/pre-archive/change-specs/`（spec delta 原件，目录名校正前）、
  `notes/pre-archive/main-specs-index.txt`（归档前主 specs 索引，460 项，无 `tide-budget-parity`）。
- 目录校正：change 的 spec delta 目录原为 `specs/tide-budget-enforcement/`，与 proposal 声明的
  capability `tide-budget-parity` 不一致；按 4.3 验收（主 specs 出现 `tide-budget-parity`）先改名再归档。

## 文件索引

| 文件 | 内容 |
|---|---|
| `4.1-real-dispatch.mjs` | 4.1 可复跑夹具（真派发 + 采样 + 断言） |
| `4.1-budget-status.txt` | pristine / before / during / after 四段 `tide budget status` |
| `4.1-session-budget.txt` | `session_budget` 全表 + task_ledger 收据 |
| `4.1-dispatch.log` | run-backlog stdout/stderr + exit |
| `4.1-summary.json` | 机器可读摘要与断言结果（PASS） |
| `4.1-shared-db-readonly.json` | 共享台账只读快照（证明未写入） |
| `4.2-concurrency-fixture.test.mjs` | 4.2 并发夹具（node --test） |
| `4.2-concurrency-fixture.log` | 夹具输出（1/1 pass，9.5s） |
| `4.2-concurrency-snapshot.json` | 重叠窗口快照 |
| `4.3-validate-strict.txt` | validate 输出 |
| `pre-archive/` | 归档前备份 |
