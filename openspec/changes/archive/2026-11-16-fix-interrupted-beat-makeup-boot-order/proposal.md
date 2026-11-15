# 打断补拍的裁决不能在「任务表还空着」的那一刻做

## 缺陷（2026-11-15 生产实证）

规格 `agent-fleet-runs`「打断回合的容差补拍」要求：启动清扫把被进程终止打断的
open run 按停机补拍同一容差规则处理，「补拍与不补拍都留可观测痕迹，不得静默」。
实现（`add-rollout-gap-durability`）写好了 `makeUpInterruptedBeat` 并按规格接线，
但**一次也没生效过**：

- `sweepRuns()` 在 `server.js:1655` 顶层同步调用；
- `cron.initCron(...)` 在 `server.js:1779` 的 `await Promise.all` 里，之后才加载记录。

于是判定发生时 `engine.allRecords()` **必然为空** ⇒ 按 `fleetId+memberId` 查不到岗位
⇒ 恒 `no-task`；而这次清扫**同时把那些 header 关掉**，每小时那轮再也见不到它们 ⇒
补拍判断在它唯一一次机会上用错的输入做完，且不会再有机会。

当日 pod 日志逐条印证：`[fleet-runs] interrupted cron beat of run run_… not made up
(no-task)`，而那些岗位好好地在 `jobs.json` 里（`state=interrupted`、`paused=false`、
`sourceTag` 齐全）。这不是「没有该岗位」，是「问得太早」。

## 变更

1. `makeUpInterruptedBeat` 增加 `runId` 入参；**引擎未载入时不再作答**，按 `runId`
   挂起并返回 `"deferred"`。
2. 新增 `cron.drainPendingMakeups()`：`initCron` 解析后统一裁决挂起的请求，逐档返回
   计数（makeup / no-task / outside-tolerance / kill-switch）。
3. `server.js` 在 `initCron` 之后调用一次并把计数打进日志（成功也留痕——规格要
   「不得静默」，成功静默同样是不可判定）。

### 为什么不用「把 sweepRuns 挪到 initCron 之后」

挪动可以修好这一处，但把「账本清扫的时机」与「任务引擎的载入时机」耦合成一个新的隐式
顺序前提——下一个在 boot 早段调 `onInterruptedRun` 的地方会再犯一次，而且同样安静。
延后裁决把前提写在**判定函数自己**身上：输入没准备好就不作答、准备好再答，调用方在
任何时刻调都安全。

## 边界（不做的）

- 不改容差窗口（沿用 `withinToleranceWindow`：2×节拍、地板 6h）。
- 不改杀开关语义（`PLATFORM_CRON_CATCHUP=0` 仍然优先，未载入时也先判 kill-switch）。
- 不引入「一轮只补一次」的新标记：一次补拍本身会刷新 `lastRun`，后续判定自然按新的
  节拍算；真要重复崩溃，那每次都是发生在窗口内的新缺口，补是规格要的行为。
- **撤回 `catch-up-interrupted-beats` 提案**：它的前提（「被打断轮次没有补拍路径」）
  是错的——路径存在且按规格接线，只是被本缺陷判死。写那份提案时我按记忆里的
  「② 仍未做」动手，没先读 `cron.js` 里已有的 `makeUpInterruptedBeat`——正是
  `check-main-before-implementing-a-recorded-todo` 那条教训的重犯。

## 验证

单测 `scripts/test-cron-interrupted-beat-boot-order.mjs`（7 例）钉住顺序：未载入 ⇒
`deferred`（**不是** `no-task`）；载入后 `drain` ⇒ `makeup` + `catchUpPending`；
drain 幂等；暂停岗位/无匹配/超窗/kill-switch 各一档。有效突变：把延后改回旧行为 ⇒
2 红（deferred 与 drain 两臂），恢复即绿。
