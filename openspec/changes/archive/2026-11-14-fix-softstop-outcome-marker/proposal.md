## Why

2026-11-14 线上实测：1904 条任务里有 **8 条**的末条执行长这样——

```json
{"kind":"execution","time":"2026-11-14T00:10:14.052Z","duration":493661,
 "state":"failed","success":false,"attempt":1,
 "error":"turn stopped early — budget soft stop (480s of 600s)"}
```

它们是**被预算在 80% 处故意停下、让收尾车道去要一份 report** 的轮次（`fix-turn-budget-soft-stop`
的设计），却与「回合自己炸了」在记录上**逐字同形**：同样的 keys、同样的 `state: failed`、
同样的 `success: false`。要区分只能对 `error` 文本做正则——而文本是人话，随时会改。

而代码里这个区分**本来就有**：`collectTurn` 软停时 reject 的 error 带

```js
err.earlyStop = true;
err.detail = { budgetSoftStop: true, elapsedMs, budgetMs, softStopAtMs, ... };
```

并在注释里写明「『这轮没拿到预算』与『这轮被故意停下以便捞回』是不同的操作员故事」；
runner 的另一个接缝（`cron-runner.js:809`）也专门保留 `detail`，注释说丢掉标记
「特性就等于存在但什么也没做」。

**丢在哪儿**：任务路径的 catch 只把 message 与 interrupted 交出去——

```js
// task-engine.js（修前）
finishExecution(t, startTime, { ok: false, error: err?.message || String(err), interrupted: err?.interrupted === true });
```

`err.detail` 在这一行消失。而 `finishExecution` 里早就有同形的先例：
`...(result?.budgetExhausted ? { skippedReason: "budget_exhausted" } : {})`，注释写着
「不标原因的话，读面只能看到『跳过了』，分不清『平台主动不跑』还是『额度用完了』」。

**后果**：这 8 条永远计入「连续失败」。`check_platform_cron_health.py` 同一晚的读数是
「命中 21 条」，其中 budget-soft-stop 占 8 条——一道本可以只报真缺陷的闸，被一类
「按设计如此」的轮次长期占着。

## What Changes

- `task-engine.js` 的 catch：把执行器自己的判定（`err.earlyStop`、`err.detail.budgetSoftStop`）
  转发给 `finishExecution`，不再只剩 message。
- `finishExecution`：软停的轮次在 history 行上写 `softStop: true`（与 `skippedReason`
  同一写法、同一理由）。**状态口径不变**——仍是 `failed`（这轮确实没跑完），本字段只补「为什么停」。
- 新增单测 `scripts/test-cron-softstop-outcome.mjs`（4 条：软停标、普通失败不标、标记必须落盘、成功轮不标）。

## 顺带修掉的一个测试卫生缺陷

新用例的红证一开始写进了**仓库工作树**（`cron-store/jobs.json`）：测试顶部是静态
`import * as engine`，而 `JOBS_FILE` 在模块求值时就由 `CRON_STORAGE_PATH` 定死，
静态导入被提升到 `process.env` 赋值之前 ⇒ 落点是 CWD 而非临时目录，且与其它用例
共用同一份 store（「Loaded N task(s)」逐条上涨即是此因）。本变更新增的用例改为
**先设 env、再动态 import**。其余既有用例是否同病未改（改动它们会影响各自的计数预期），
但已在 `tasks.md` 里点名留待处理。

## Capabilities

### Added Capabilities

- `cron-module`：**A round stopped early says why it stopped** —— 早停的轮次 SHALL 在
  执行记录上带机器可读的原因，SHALL NOT 与「自己失败的轮次」不可区分。

## Impact

- `task-engine.js`：catch 转发两个字段 + history 行一处条件展开（共 3 处小改）。
- 新增 `scripts/test-cron-softstop-outcome.mjs`（4 条）。
- 读面：`history[]` 行多一个可选布尔键（`softStop`），向后兼容——既有读面忽略未知键；
  `check_platform_cron_health.py` **可以**据此把这 8 条从「连续失败」里分出来，
  但那是另一个仓的判据，本变更不动它（见 tasks 4.2）。
- 存量数据**不回填**：过去的行没有这个键，改不回来；本变更只保证今后分得开。

## 回滚点（硬约束②）

- 纯服务端三处小改 + 一个单测文件：回滚即 `git revert`，**无数据迁移、无开关、无清单改动**。
- 回滚后新产生的软停行会再次与真失败同形——也就是说回滚恢复的是「读面分不清」，
  这一点必须写在回滚说明里，不能只写「revert 即可」。
