# 重启打断的执行也要落一条 interrupted 回合事件

## Why

规格 `agent-fleet-core` 已经写明：**每次舰队成员回合结束、或被如实判定为未执行，系统 SHALL 追加一条回合结果事件**，`status ∈ ok|failed|interrupted|skipped`；并且「未执行（skipped）不冒充执行」那条把 **interrupted 计入「真实回合」**（presence 时钟要推进）。而实现里有一条路径整条绕过它：

- `task-engine.js` 载入时把遗留的 `state=running` 一律改写 `interrupted`（注释写着 **"never re-executed"**），只 push 进 `repairQueue` 的是 `queued`；
- `settle()` 只对**跑完**的执行写 `history` 与回合事件；被打断的执行从未跑到 `settle()`，于是 `member_turn_events` 里**一行都没有**。

2026-11-15 追「投研首席 3 天没报告」时实测（cell `1da519d4c1c0bf89`）：作业 `job_1793413191929_jx62e4`（`30 9 * * 1-5`）最后一次 ok 回合 11-12T05:28Z；11-13、11-14 两个工作日的 01:30Z 槽位**既无回合也无报告**；11-15T00:52Z 的一次补跑（`sessionId=…--r1794703943979`）同样没有任何回合行。作业现为 `state=interrupted`、`error="cell restarted during execution"`、`paused=false`。

规模：877 个作业里 **103 个 `state=interrupted`**，其中 **102 个 `paused=false`**。

后果分两档，都很贵：

1. **小时级岗位无害**（下一小时照跑）；**日频岗位丢一整天**——一次 cell 滚动 × 日频 = 整天没有回合、没有报告。
2. **所有以回合表为数据源的判据都看不见它**：驾驶舱说「上次成功」、健康闸说「本窗无应触发」，因为它们读的是回合表；而证据只剩 `lastRun`，它只保留最新一次，两天前的槽位到底是「没跑」还是「跑了被打断」事后无从查证。

## What Changes

- **载入时留痕**：`task-engine.js` 把 `running → interrupted` 改写时，同时在记录上写 `interruptedAt`（检测时刻）。它是「这次重启打断了一轮」的唯一物证，且随记录持久化（`initTaskEngine` 载入后本就 `saveTasks()`）。
- **开机补一条回合事件**：`server.js` 在 `cron.initCron(...)` 之后扫一遍记录，凡 `state=interrupted` 且带 `interruptedAt`、还没记过的，走**既有** `ctx.recordFleetTurnEvent(job, { ok:false, interrupted:true, error }, { startedAt, endedAt })` 落一行 `status=interrupted`、`errorKind=cell_restart` 的回合事件，然后打标 `interruptionRecordedAt` 并 `saveTasks()`。
  - 复用既有归属解析（`sourceTag → origin.fleet`）与既有 shaping（`shapeTurnOutcome` 认 `interrupted:true`）；**不新增身份判定、不改表结构**。
  - `startedAt` 取记录的 `lastRun`（那一轮真正开始过），取不到则退 `interruptedAt`；`endedAt` 取检测时刻。
  - **幂等**：同一条记录只落一次（`interruptionRecordedAt` 落盘），第二次重启不再重复。
  - **无舰队归属的普通定时任务不产出事件**（按规格：非舰队回合不产出事件）——`recordFleetTurnEvent` 自己返回 null，这里只保证不因此崩。
  - 写事件失败只 warn，**不阻断启动**（与 cron-runner 里三处同款降级）。

### 明确不做

- **不改「running 载入即 interrupted 且永不重跑」这条语义**。重跑与否是另一个决定（幂等性未知，日频补跑已有 `catchUpPending` 机制）；本变更只让这件事**可见**。
- 不回填历史：11-13/11-14 那两轮已无从查证，只从下一次重启起生效。

## Impact

- 代码：`task-engine.js`（载入留痕 + 导出打标入口）、`server.js`（开机 sweep）。
- 规格：`agent-fleet-core` 增一条要求（「重启打断的回合同样落在回合表里」），不修改既有条目正文。
- 测试：新增 `scripts/test-cron-interruption-turn-event.mjs`，四臂——落一行/幂等/无归属不产行/其余状态不动。
- 部署：无 schema 变更、无新配置项；随镜像上产。出片基线须含在役源（本分支基于 `1ebf855ad`）。
