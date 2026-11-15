# 轮换判据按历史行的类型分流，别把「到期没跑」当成「上一轮失败」

## Why

`task-engine.js` 的开跑前会话轮换门写着：

```js
const lastOutcome = Array.isArray(t.history) ? t.history[t.history.length - 1] : null;
const lastFailed = Boolean(lastOutcome) && lastOutcome.success !== true;
```

`success !== true` 把 `success === null` 也算成失败，而 `history[]` 里恰好有**三种**形状的
`success` 不是 `true`——同一文件 1059 行那段注释就是这件事的墓志铭：「同一个形状
(`success: null`) 被我误读成失败三次」。仓里甚至有专门的分类器
`server/history-kinds.js`（`classifyHistoryEntry`，同一文件 1069 行**已经 import**），
它存在的唯一目的就是让读方按 `kind` 分流、别再按形状猜；轮换门是少数没走它的读方。

后果一：**「到期没跑」触发换会话**。`{kind:"missed", success:null}` 表示这一轮排期到了但从未
开始（cell 在睡、或队列把它丢了），它没有失败的子进程、也没有值得丢弃的上下文，却让下一轮
凭空换一个新会话，把累积的上下文扔掉。

后果二：**账本读不懂**。`history[].sessionRotated: true` 是三种成因（worker 车道溢出／上一轮
失败／token 达窗口阈值）的并集，行上不记是哪一种，读方只能反推。

2026-11-15 线上实测（7 个 cell，全部 `history[]` 共 6,977 行）：

| 归因（按现行代码规则逐行反推） | 行数 |
|---|---|
| 上一行是失败的执行 | 788 |
| 上一行是 `missed`（到期没跑，从未开始） | **93（9.3%）** |
| 上一行成功且 token 远低于阈值（89,600） | 123（另有 `rotateNextSession` 一条未排除的通路，见 design） |
| 全历史出现过的真溢出／上下文压力行 | **0** |

## What Changes

- 轮换门 SHALL 用 `classifyHistoryEntry()` 判定「上一轮失败」：只有
  `kind === "execution"` 且 `success !== true` 才算失败；`missed`、`superseded`、
  `queued-upgrade`、`meta` SHALL NOT 触发轮换。
- 三个既有触发条件（worker 车道溢出标记／上一轮失败／token 达窗口阈值）SHALL 保持不变，
  判据抽成导出的纯函数 `rotationCause()`，供执行路径与测试共用。
- 历史行 SHALL 记下轮换的成因（`sessionRotatedCause`），让 `sessionRotated: true` 不再是一个
  说不出理由的并集；取值 `overflow` / `failed_round` / `context_pressure`。

## Impact

- 能力：`cron-module`（新增一条需求）
- 代码面：`task-engine.js`（轮换门 + 执行行写入）、`scripts/test-cron-session-rotation.mjs`
- 行为面：只有「上一行是 missed/superseded/meta」这一支改变行为（不再换会话）；
  失败与阈值两支逐字节不变
- 不改变持久化形状：`history[]` 只多一个可选字段，读方忽略未知字段
