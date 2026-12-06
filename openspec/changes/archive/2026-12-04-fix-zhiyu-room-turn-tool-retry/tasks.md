# Tasks

## 1. 只重试未派发的连建失败

- [x] 1.1 用 `PRE_DISPATCH_CODES` + `isPreDispatchError(err)`（遍历 `err.cause` 链）替换 `RETRYABLE_RE` 文本匹配。
- [x] 1.2 `retryable = isPreDispatchError(err)`；`sawOutput` 与最大次数判断保留。
- [x] 1.3 注释记录「已派发回合可能已跑写工具，不能靠文本增量判断是否重放」。

## 2. 验收

- [x] 2.1 `scripts/test-zhiyu-room-turn-retry.mjs`：callAgent 执行写工具后抛 `a2a_timeout`，断言 callAgent 只被调用 1 次。
- [x] 2.2 负例：首次 `fetch failed` + `cause.code=ECONNREFUSED`、第二次成功，断言重试 1 次并落一条 agent 回答。
- [x] 2.3 红证：未修代码下写工具用例调用 2 次（整轮重放）；负例 1 次（旧的文本正则匹配不到 `fetch failed`）。修后两条全绿。
