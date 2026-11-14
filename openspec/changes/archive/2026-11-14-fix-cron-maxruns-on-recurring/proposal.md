## Why

`cron-module` 里**早就有一条规格**要求这件事：

> ### Requirement: Finite runs close themselves out
> A recurring task with a maximum run count **SHALL count completed scheduled executions**
> (run-now and re-runs included), **transition to `completed` on reaching the cap, stop firing**,
> and expose progress (executed/cap) on the task record.

**实现只做到了 interval 一条路。** 对 cron 任务，`maxRuns` 被接受、却永不生效——
这不是「新功能」，是**实现与既有规格不符**。

`runs` 只在 `onIntervalFinished` 里自增，而那个函数第一行就是：

```js
function onIntervalFinished(task) {
  if (!task || !task.interval) return;      // ← cron 任务到此为止
  task.runs = (task.runs ?? 0) + 1;
  ...
}
```

于是 `scheduleJob` 里的退役门永远为假：

```js
if (task.maxRuns != null && (task.runs ?? 0) >= task.maxRuns) {
  task.status = "completed";
  return task;
}
```

线上活证据（2026-11-14 只读实测，`2b043ce050ca134c`）：

```
job_1793545719158_u4ar00   cron: "00 09 * * *"   maxRuns: 1   runs: 0   history: 5（5 次真跑过）
```

**声明「只跑 1 次」，实际跑了 5 次，而 `runs` 显示 0。** 这不是数据错误，是这条路径从来不计数。

而 `validateCron` 那侧是**明确放行**这个组合的（唯一的限制是「maxRuns 必须有循环形态」，
cron 正是循环形态）：

```js
if (maxRuns !== undefined) {
  if (!Number.isInteger(maxRuns) || maxRuns < 1) throw new Error("maxRuns must be a positive integer");
  // A cap only means something on a repeating form.
  if (!cron && !interval) throw new Error("maxRuns requires a recurring form (cron or interval)");
}
```

所以这是**「接受但静默失效」**：调用方声明了上限、系统收下了、然后永远不执行它。
对使用者而言，这比直接报错更坏——无声的承诺。

## What Changes

让上限对**两种循环形态**都成立，而不是只对 interval 成立：

- 完成钩子对「有 `maxRuns` 的任意循环任务」都计数 `runs`；达到上限即
  `status: "completed"`、取消句柄、`nextRun` 置 null（与 interval 路径同一套语义，不复制第二份）。
- **只对声明了 `maxRuns` 的任务计数**：其余 cron 任务的 `runs` 保持 0，持久化形状零变化
  （`saveTasks` 本来就只在 `maxRuns != null` 时才写这两个字段）。
- interval 的既有行为逐字不变（它本来就走这条路）。

## 口径决定（硬约束③：有歧义选可验证更严的一侧；此处先例是 golden）

两种修法都能消除「声明被忽略」，这里选**执行上限**而不是**拒绝组合**：

规格即 golden：它已写明「SHALL count … SHALL transition to `completed`」，所以「让上限生效」
不是口径选择，而是**对齐既有规格**。剩下唯一的口径选择是「要不要从 history 反推补计数」，见下。

| 修法 | 结果 | 为什么不选 / 选 |
|---|---|---|
| **执行上限**（本变更） | 声明的语义真的成立 | **选它**：代码注释写着「A cap only means something on a repeating form」，cron 就是循环形态；校验也明确放行 ⇒ 作者意图是生效。且实测全集群**只有 1 条** cron 任务带 `maxRuns`，影响面已被量到。 |
| 拒绝组合（`maxRuns` 不能配 cron） | 新声明被挡住 | 不选：它让存量那条**永远**停在「声明了但无效」，且会否掉一个语义上完全合理的请求（「这条日报只发 3 期」）。 |

**已知代价**：那条存量任务 `runs: 0` 而历史里已有 5 次执行（历史无法回溯计数）。
修好后它下一轮执行会把 `runs` 推到 1、随即按上限退役。也就是「声明只跑 1 次」从
「跑了 5 次还在跑」收敛成「再跑 1 次后停止」——比现状更贴声明，但不追讨已经多跑的 4 次。
**不从 history 反推 seeding `runs`**：那会让一条从未真跑过的历史误算成已跑满，
把一个新任务直接退役掉，代价比多跑一次大得多。

## Capabilities

### Modified Capabilities

- `cron-module`：`Finite runs close themselves out`（把既有要求显式覆盖到**每一种循环形态**，
  并写明 `completed` 是设计内终态、读面不得把它当「没跑成」）。

## Impact

- `cron.js`：`onIntervalFinished` 的早返回条件放窄到「既非 interval、也没有 maxRuns」；
  重新武装只对 interval 做（cron 的 node-schedule 句柄自己会重复）。
- 新增单测 `scripts/test-cron-maxruns-cron.mjs`：cron + `maxRuns` 跑满即退役 / 不带上限的
  cron `runs` 仍为 0 / interval 上限行为不变。
- **新引入一个终态值** `status: "completed"`（线上当前 0 条）。所有读面都要能容纳它：
  本变更同步给只读体检 `check_platform_cron_health.py` 加「已跑满上限」档（只报事实），
  否则一条按上限退役、末条失败的任务会被该闸当成**永久红**。
- 出片后 `job_1793545719158_u4ar00` 的 `tz` 仍需 owner 修（另见 `fix-cron-tz-edit-validation` 3.5）；
  两个缺陷叠在同一条记录上，但彼此独立——tz 修好后它才会真的再跑那一轮。

## 回滚点（硬约束②）

- 纯服务端行为修正 + 一个单测文件：回滚即 `git revert` 本变更的提交，无数据迁移、无开关、无清单改动。
- 已写入的 `status: "completed"` 行不会因回滚而自动复活（那是持久状态）。回滚前请先数一遍
  `status === "completed"` 的任务数并记下来；若需要恢复某条，是把它 `resume`/改回 `scheduled`，
  **不要**批量改盘（cell 内存持有记录，盘上直改会被下一次保存覆盖）。

## 补充：本变更与 tz 修复为何落到新分支上（2026-11-14 事故记录）

出片前必须验证「快照基线是在役基线的**后代**」。我此前没验，代价是：

```
d27299665（当时在役基线）与 275a13832（我出片的基线）互不为祖先，merge-base 停在 70f7a989
git diff d27299665 275a13832 -- server lib gateway web/src miniapp facet db.js server.js
  → 169 files changed, 2013 insertions(+), 25527 deletions(-)
```

我从 `release/cell-session-persona` 出片、构建 `sha-f01b8b8`、抬五处引用、四 Deployment 全绿、
外网 200、pod 内也 grep 到了自己的修复——**发布完全成功，产出是一次生产回退**：删掉了
`gateway/zhiyu/voice-attribution.js`（会议录音按人派发）、`gateway/team-directory.js`、
`facet/team-console-proxy.js`、`web/src/pages/TeamDirectoryPage.tsx`，以及
**`server/cron-runner.js` 的软停整段**（镜像内 `budgetSoftStop=0`）。

三道既有闸全绿，因为**没有一条问谱系**：`check-release-lines` 只比 gitee↔origin 同分支；
`make-public-snapshot` 的 freshness 只问「HEAD 缺 main 多少」；`fd-image-coherence-gate`
只问「四处引用同不同片」——五处确实同片，同片地错了。

**故本变更与 tz 修复已移到 `fix/cron-tz-and-maxruns-on-served-base`**，基点为
`converge-trunk-from-ship-20261114`（`26d652997`，同时含在役基线与最新 main）：

- 谱系自证：`git merge-base --is-ancestor d27299665 HEAD` → YES；当时领先 61 笔、落后 **0** 笔。
- 软停整段在位：`grep -c budgetSoftStop server/cron-runner.js` → **4**（上次正是它被删成 0）。
- 该基线之上 51 条测试全绿（tz 6 / maxRuns 5 / parity 10 / catchup 11 / decisions 13 /
  missed-watermark 6）。

其后另一会话把在役基线推进到 `08c420927` 并滚出 `sha-abc005f`（线上四处同片、外网 200）；
核对：**`08c420927` 是本分支的祖先，落后 0 笔、我领先 4 笔**，且它不含我的修复
⇒ 本分支正落在新在役片的下游，位置正确，出片时只需重新取一次在役基线再验一次。

**判据（下次别再靠记性）**：出片前 `git merge-base --is-ancestor <在役基线> <快照基线>` 必须为真；
在役基线从 **pod 内 `/app/BUILD-INFO.json` 的 `baseCommit`** 取，不取分支名——分支名是意图，
`baseCommit` 是事实；而它是**活的**，本次两小时内从 `d27299665` 变成了 `08c420927`，所以要在
出片当天当场重新取。
