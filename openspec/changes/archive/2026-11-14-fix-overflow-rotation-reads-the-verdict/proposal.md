## Why

这是今天同一条线上的第四处：**结构化判定存在，判据却读人话**。

`finishExecution` 末尾决定「下一轮要不要换会话」用的是：

```js
if (!ok && isContextOverflowError(t.error)) t.rotateNextSession = true;
```

而 `isContextOverflowError` 是**对 error 文本做正则**：

```js
/CONTEXT_WINDOW_EXCEEDED|context overflow|context window exceeded|maximum context length|too large for (?:this|the) model/i
```

可执行器在同一轮早就有结构化判定。`collectTurn` 的 `contextPressureDetail`
（`server/cron-runner.js:675`）产出：

```js
{ kind: "context_overflow" | "turn_budget_exceeded", contextPressure: true, overflow?: true, ...token 事实 }
```

于是同一条区分有两个来源：结构化的是**事实**，正则的是**猜**。今天上游或运行时换个措辞
（本地化、被包一层、改名），换会话就静默失效；而失效的后果不是报错，是**下一轮继续用
那个已经撑爆的会话、每轮都溢出**——一个只需要一次判断就能止损的问题，会一直重复。

这也是 `distinction-must-survive-to-the-record` 那个族的反面：上一处是「判定死在路上」，
这一处是「判定到了、但没人读，读的是文本」。

**量词是判据的一部分**：`contextPressure` 对「真撑爆窗口」（`kind: context_overflow`）
与「压缩次数过多」（`kind: turn_budget_exceeded`）**都为真**，只有 `detail.overflow`
才是真溢出。拿 `contextPressure` 当溢出会在压缩压力上也换会话——那是另一种错，
所以新增用例 ③ 专门守这一条。

## What Changes

- `task-engine.js` 的 catch：转发 `err.detail.overflow`（→ `contextOverflow`）与
  `err.detail.contextPressure`（→ `contextPressure`）。
- `finishExecution`：换会话判定改为 `result?.contextOverflow === true || isContextOverflowError(t.error)`
  ——**结构化优先、正则回退**。回退必须保留：跨进程/老路径上仍可能只有 message
  （用例 ② 守它）。
- history 行增加 `contextPressure: true`：因上下文压力早停的轮次与软停同理，也要说得出原因。
- 新增 `scripts/test-cron-overflow-rotation.mjs`（5 条）。

## Capabilities

### Modified Capabilities

- `cron-module`：**A round stopped early says why it stopped** —— 早停原因的判定 SHALL
  取自执行器的结构化结论，文本匹配只作回退；「下一轮换会话」同样按结构化结论决定。

## Impact

- `task-engine.js`：catch 转发两处 + 判定改成析取 + history 行一处条件展开。
- 新增 `scripts/test-cron-overflow-rotation.mjs`（5 条）。
- 兼容性：正则回退保留 ⇒ 只有 message 的路径行为不变（逐字）；结构化标记只在
  `detail.overflow === true` 时生效，而那本来就是「真溢出」的定义。
- 存量数据不回填。

## 回滚点（硬约束②）

- 纯服务端三处小改 + 一个单测文件：回滚即 `git revert`，无数据迁移、无开关、无清单改动。
- 回滚恢复的是「换会话依赖对 error 文本做正则」这一形态：只要上游措辞不变就看不出差别，
  措辞一变就静默失效——所以回滚说明要写明这条**不可观测的**回归路径。
