# Design — expose-cron-session-occupancy

## D1. 记两个原始数，不记比例

比例是派生值。存 `ratio` 就要同时存「当时除的是哪个窗口」，否则换了窗口之后旧行就再也
解释不清；而存 `promptTokens` + `contextWindow` 本身就是证据，读面想按什么口径算都行
（本次 / 比例 / 距阈值还差多少）。同仓的反例很多：同一个量两处各存一份派生值，改一处忘
一处就变成「两个互相矛盾的真相」。

## D2. 高水位，不是最后一帧

`cron-runner.js` 已经取的是 `max`：一轮里可能有多步，压缩之后后一步会变小，而我们要的是
「这一轮实际顶到多高」。记最后一帧会系统性低估——低估在「快满了」这件事上是最坏的方向
（漏报，而不是误报）。

## D3. 缺失就省略（absent, not defaulted）

仓里已有的定式：`contextPressureDetail` 里 `contextWindow` 缺失时**不写这个键**，注释写的是
「a null contextWindow means the runtime never resolved it」。这里沿用：

- `undefined` / `null` → 省略键；
- `0` 或负数 → 省略键（`promptTokens: 0` 会被读成「空会话」，这是 `Number(null) === 0`
  那个坑的同一个形状）；
- **绝不**回落成 `CRON_CONTEXT_WINDOW`（128000）——运行时解析出的真窗口在某些 provider 上
  是别的值，而 `cron-runner.js` 明确拒绝目录声明值，回落常量等于把那个拒绝撤销掉。

## D4. 分子实测 / 分母常量——这笔账先记下，不在本 change 里算

`shouldRotateSession` 现在做的是 `(tokens.cacheReadTokens + tokens.inputTokens) >= 128000 × 0.7`：

- 分子来自运行时实测（`tokens` 是 provider 报的 usage）；
- 分母是**常量** `CRON_CONTEXT_WINDOW`，而同一个回合的 collector 手里有运行时解析出的真窗口。

两者在真窗口 ≠ 128000 的模型上就是混合口径。**但本次不改它**，理由有两条：

1. 同一函数上另有一支未合入的分支（`fix/rotation-ignores-missed-history` 的
   `rotationCause`），两个会话同时改同一判据必然互相打回；
2. 改它之前得先知道**差多少**。本 change 落下去之后，每行都有 `promptTokens` 与真窗口，
   于是「比率按常量算 vs 按真窗口算差几倍」变成一条可查的分布，而不是又一次推理。

量它的方法（下一步，不属本 change）：取已有 `contextWindow` 的行，统计
`1 − contextWindow / 128000`；若某些 provider 系统性偏离，阈值就得按 provider 分组，或者
判据改成「用本行自己的窗口」。判据先有数据再动。

## D5. 读面为什么放在 `cron_list` 而不是新开一个工具

`cron_list` 是「我的定时任务现在怎么样」的读面，而「它的会话快满了」正是这个问题的答案
之一。新开工具会让它成为又一枚没有调用方的判据（本仓的老坑：判据齐全但零调用方＝不存在
的闸）。格式化逻辑放在 `server/cron-list-view.js` 的纯函数里，所以它有测试面——`cron-mcp.js`
在 import 时就会起 stdio server，测不了。

## D6. 字段命名

历史行用 `promptTokens`，**不用** `inputTokens`：后者在 `row.tokens` 内部指的是未命中缓存的
那部分（`inputTokens`），与「整个被计费的 prompt」相差一个 `cacheReadTokens`。同名字两义是
这类读数被读反的直接原因，所以宁可多一个名字也要把它分开。

worker 车道（`server/worker-slots.js`）用的是 `inputTokens`。本次**不动它**（那是池子的
记账口径，改名字要连带它的读面），但两者算的是同一个量——`promptTokens` 的注释里写明了。
