## Why

2026-11-14 在做平台定时任务体检（`add-platform-cron-health-gate`）的首跑里抓到一条**已死 7 天、
而所有面都显示正常**的任务：

```
[2b043ce0] job_1793545719158_u4ar00   cron="00 09 * * *"  tz="Shanghai"  status=scheduled
  末次执行 2026-11-07T03:17:46Z（已 7 天）；此前 8 天正常跑过 5 次
```

`tz: "Shanghai"` 不是 IANA 名（`Asia/Shanghai` 才是）。实测 Node 的
`Intl.DateTimeFormat` 与 `cron-parser` **同一库同样抛错**（`CronDate: unhandled timestamp: null`）
⇒ 引擎解析不出这个排期，它**不可能再按排期触发**，而 `status` 仍停在 `scheduled`、`paused: false`，
没有任何通道会报这件事。

根因是**校验的触发条件写得太窄**，不是数据被手改错了那么简单：

```js
// cron.js#updateJob（第 707-711 行）
if (cron !== undefined) {
  if (!cron || typeof cron !== "string") throw new Error("cron must be a non-empty string");
  const invalid = validateCron(cron, tz ?? task.tz);   // ← tz 只在「同时带了 cron」时才被校验
  if (invalid) throw new Error(invalid);
}
...
if (tz !== undefined) task.tz = tz || null;            // ← 但只要提供了就无条件落盘
```

于是「**只改时区、不动表达式**」这条最自然的编辑路径完全绕过了校验——
而 `server/cron-mcp.js:310` 的 `if (tz !== undefined) body.tz = tz;` 正是这么发的
（`cron.tasks.update` 允许只传 tz）。一次只改时区的编辑，就能把任务改成再也跑不起来的形状，
之后没有任何机会被拦下。

第二条相关缺陷：即使在**创建**路径上（`addJob` 的 `validateCron(cron, tz)` 确实校了 tz），
失败信息也被吞成 `invalid cron expression: 00 09 * * *`——**表达式是对的，错的是时区**，
这个文案会把人引向错误的方向。

## What Changes

- 新增 `validateTimezone(tz)`：用 `Intl.DateTimeFormat(undefined, { timeZone: tz })` 判可解析性。
  选它与引擎同源：`cron-parser` 的 `CronDate` 走的就是 ICU 时区库，实测两者对 `"Shanghai"`
  给出同样的拒绝——用别的白名单判会与引擎走散。
- **时区一旦提供就校验**，与「是否同时带了 `cron`」解耦：
  - 创建（`addJob`）：`tz` 提供即校验，不再依赖 `cron` 分支；
  - 编辑（`updateJob`）：同上，且**校验发生在落盘之前**。
- **错误文案说真话**：`validateCron` 在解析失败时若时区本身不可解，返回时区错误
  （`invalid timezone: …（要 IANA 名，如 Asia/Shanghai）`），不再一律报成 cron 表达式错。
- 存量坏值不自动改写（那是数据修复，须走 app 写路径并由人确认）；本次只保证
  **不再产生新的坏值**，修好之后那条存量任务可以被一次合法的 `tz` 编辑救回来。

## Capabilities

### Modified Capabilities

- `cron-module`：`Schedules are timezone-aware` —— 时区校验 SHALL 在**每个写面**上成立，
  且 SHALL NOT 依赖同一次请求里是否携带 cron 表达式。

## Impact

- `cron.js`：新增 `validateTimezone`；`validateCron` 的错误归因；`addJob` / `updateJob` 各加一处校验。
- 新增单测 `scripts/test-cron-tz-validation.mjs`（红：只改 tz 为不可解值必须被拒；绿：只改 tz 为合法值必须生效且不动表达式）。
- 对存量数据**无迁移**：151 条带显式 `tz` 的 job 里 150 条是 IANA（`Asia/Shanghai` 148 /
  `UTC` 2），只有 1 条是坏值 —— 收紧校验不会误伤合法用法。
- **行为变化需要留意**：以前「只改 tz」总是成功，改完后非法值会被 400 拒绝。这正是本变更的目的；
  若某个客户端长期依赖写入任意字符串，它会立刻在这个面上暴露出来（而不是几周后以「任务不再跑」的形态）。

## 回滚点（硬约束②）

- 纯服务端校验 + 一个单测文件：回滚即 `git revert` 本变更的提交，**无数据迁移、无开关、无清单改动**。
- 唯一「不可回滚」的后果是：回滚后新写入的非法时区会再次被接受并让任务静默停摆——
  也就是说回滚点恢复的是缺陷本身，这一点必须写在回滚说明里，不能只写「revert 即可」。
