## Why

这是同族缺陷的第三处：**入口接受、执行面不认**。前两处是 `maxRuns` 在 cron 任务上被接受却永不计数
（`fix-cron-maxruns-on-recurring`）、`tz` 在「只改时区」的编辑路径上绕过校验
（`fix-cron-tz-edit-validation`）；这一处的形状是**换排期形态只换了一半**。

`addJob` 把三种形态做成互斥，写得很明确：

```js
if (interval !== undefined) { if (cron || when) throw new Error("interval is exclusive with cron/when"); }
if (delayMinutes !== undefined) { if (cron || when || interval) throw new Error("delayMinutes is exclusive with cron/when/interval"); }
```

而 `updateJob` 只有两个分支清对手字段：

```js
if (cron !== undefined) task.cron = cron;      // ← 不清 interval/anchor
if (when !== undefined) task.when = when;      // ← 不清 interval/anchor
if (delayMinutes !== undefined) { …; task.cron = null; task.interval = null; task.anchor = null; }
if (interval !== undefined) { …; task.cron = null; task.when = null; }
```

于是「先建成 `interval`（例如每 40 天）、后改成 cron」产出的记录**同时带 `interval` 与 `cron`**
——这个形状 `addJob` 会直接拒绝。而真正决定触发的是 `scheduleJob` 的取值顺序：

```js
const spec = task.interval ? new Date(nextIntervalOccurrence(task))
           : task.type === "recurring" && task.cron ? (tz ? { rule, tz } : rule)
           : new Date(task.when);
```

`interval` 在前 ⇒ **旧节奏继续生效**，新 cron 只存在于记录上。列表页、`cron.tasks.list`、
cron-mcp 的 `describeCron` 读的都是 `task.cron`，所以**面板显示的是新排期、实际按旧间隔跑**，
两端各自都自洽、没有一处会报错。实测（本变更的红证）：每 40 天的任务改成 `0 9 * * *` 之后
`nextRun` 仍在 40 天后。

可达面不是理论上的：`server/routes/cron.js:91` 把 `req.body` 原样交给 `updateJob`，
cron-mcp 的 `toolUpdate` 也同时收 `interval` 与 `cron`。fleet 对账不碰这条路径
（`materializedSpec` 只产出 `cron`），所以它现在**不**是一条已在生产中发作的故障——
但它是一条任何人一次编辑就能踩进去、且踩进去之后没有任何信号可看的路径。

## What Changes

- `updateJob`：`cron` 一旦提供，清 `interval` 与 `anchor`；`when` 一旦提供，同样清。
  判据不是「顺手补两行」，而是**写面只产出 `addJob` 也会接受的形状**——一个存储记录
  不该同时带两种排期形态。
- 新增单测 `scripts/test-cron-form-switch.mjs`：三条红证（interval→cron、interval→when、
  「形状必须是 addJob 能接受的」）+ 两条对照（cron→interval 本来就对、只改 prompt 不动武装时刻）。
- 不触碰 `scheduleJob` 的取值顺序：那里 `interval` 在前是对的（interval 规则可能超出五段 cron
  能表达的范围，`Interval rules are the truth` 已把它定成真源）；要在写面保证「不该同时出现」。

## Capabilities

### Modified Capabilities

- `cron-module`：`Update preserves identity and history` —— 就地改排期形态 SHALL 替换旧形态，
  SHALL NOT 留下会抢先的旧字段；记录上报的形态 SHALL 就是实际触发的形态。

## Impact

- `cron.js`：`updateJob` 两个赋值分支各加两行清场。
- 新增 `scripts/test-cron-form-switch.mjs`（5 条）。
- 存量数据：本次**不改写**任何已存在的双形态记录。2026-11-14 在生产 pod 内实测
  （`/data/cells/*/data/cron-store/jobs.json`，7 个文件）：

  ```
  {"files":7,"tot":1904,"cron":155,"interval":0,"both":0}
  ```

  ⇒ 线上**一条 interval 任务都没有**，双形态记录 0 条。所以这是一条**潜伏路径**
  （API/UI 都收 `interval`，一次编辑就能踩进去），不是已在发作的故障。这也是本变更
  的诚实边界：它修的是「以后不会有人踩」，不是「线上的坏数据」。
- 既有 `test-cron-parity` 的「cron→interval」用例是本变更的对照面，未改其语义。

## 回滚点（硬约束②）

- 纯服务端两处赋值 + 一个单测文件：回滚即 `git revert`，**无数据迁移、无开关、无清单改动**。
- 回滚恢复的正是缺陷本身：改形态会再次只改一半，且**症状是静默的**（面板显示新排期、
  实际按旧节奏跑），所以回滚说明不能只写「revert 即可」。
