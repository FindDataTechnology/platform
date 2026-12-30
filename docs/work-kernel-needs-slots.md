# Work 内核：卡间依赖边与节点内多槽（`needs` / `slots`）

> 状态：2026-12-30 落地（`packages/facet-kernel/src/work.js`）。
> 定位：**同一个内核**的两项补齐——不新增调度状态机，不改 Tide 台账语义，只是让
> run-card 这一层能表达「谁等谁」和「一台机器一次跑几张」。

## 为什么要补

实测（2026-12-30 06:45–06:48，隔离 space `content-tide-promo`，单节点 `mac-content`）：
三张真卡各自 40–45 秒，**严格串行**，下游合成卡先于它声明的上游完成。原因有两条，
都是内核缺口，不是配置问题：

1. `tick` 里是 `for (const task of due) await executeDue(...)` —— 并行度只等于节点数；
2. `card.upstream` 只被搬运（注释原文 "Carried, not interpreted"），
   `NOT_EXECUTED_REASONS` 里预留了 `upstream_not_executed` 却**没有判定方**。

## 1. `needs`：卡间依赖边

```json
{ "id": "compose", "needs": ["shot", "voice"], ... }
```

语义：

| 情形 | 行为 |
| --- | --- |
| 所有上游 `committed`，或上游是周期卡且 `lastRunState === "committed"` | 就绪，正常执行 |
| 上游 `pending` / `working` / `leased` | **不执行也不结算**；`skipped` 里记 `upstream_pending` + `waitingOn` |
| 上游 `not_executed` / `abandoned`，或该行不存在 | 结构化失败：本卡终态 `not_executed`，`stateReason=upstream_not_executed`（周期卡也终态，不在同一死边上反复空转） |

声明期（`declare` / `update`）就拒绝坏图，不留到半夜：

- `NEEDS_UNKNOWN_CARD` —— 引用未声明的卡（前向引用也不允许：先声明上游）。
- `NEEDS_CROSS_SPACE` —— 跨 space 引用。
- `NEEDS_CYCLE` —— 会成环。
- `INVALID_CARD` —— 自指、非字符串、重复（去重后保留顺序）、超过 `MAX_CARD_NEEDS=64`。

被阻塞的卡**保持原有到期窗口**（`nextAt` 不动），所以上游一提交，下一次 tick 自然
接上；不需要额外的「唤醒」写入，也就没有第二份待办。

## 2. `slots`：节点内多槽

```bash
facet work tick --once --slots 4          # 或 FACET_WORK_SLOTS=4
facet work up --interval-ms 30000 --slots 18
```

- `tick(now, { slots })` 或引擎选项 `slots`；上限 `MAX_TICK_SLOTS=64`，默认 **1**
  （与历史行为逐字节一致）。
- 仍然是**一个 tick 租约**：租约是节点对 space 的占用，不是每卡一把锁；每个卡各自
  走自己的任务租约与 `generation` 围栏。
- 共享 `card.workbench` 的卡仍互斥（同一工作区、同一个租约键），抢不到的那张记为
  `busy` 并保持到期，下一次 tick 继续。
- 并行度上限 = 节点数 × 每节点 `slots`；跨机扩展仍靠多节点（`facet fleet node up`）。

## 3. 真实起止时间

`evidence` 行现在带 `startedAt / endedAt / durationMs`，`ledger` 行的
`latency = endedAt - startedAt`。时间戳由**执行器**给出：

- 会话型 harness（`createSessionHarnessExecutor`）在 `session.turn()` 前后读墙钟，
  写入 draft 的 `facts.turnStartedAt / turnEndedAt / turnMs`；结算优先采用它。
- 其他执行器不报时间时回落到内核注入的 `now`（旧行含义不变），内核本身仍是纯状态机，
  测试可完全重放。

## 4. 验收与现状

- 单测：`test/facet-work-needs-slots.test.mjs`（9 条，含并发上限、workbench 互斥、
  死上游终态、周期上游 `lastRunState` 满足、evidence 时间戳）。
- 回归：`node --test test/facet-work-*.test.mjs` 全绿（144 条）。
- 仍未做的（下一刀）：内容卡强验收（`artifact-exists` / `output-contains` 默认必填）、
  把「额度不足 / 配额拒绝」识别成独立失败类并阻断重试风暴、
  `execution-plan`（`facet plan`）直接物化成 work 卡（现在只物化到 Tide）。

## 5. 部署版实测（2026-12-30 07:47 / 07:49，`mac-content`，release `5e9201c` → `1d76ffd`）

隔离 space `kernel-verify`，本地 JSON-RPC 桩每次调用固定 3 秒（可观测真实并发）：

| 步骤 | 结果 |
| --- | --- |
| `tick --once --slots 3`（kv-a、kv-c 独立，kv-b `needs:[kv-a]`） | `kv-a`、`kv-c` 同一次 tick 内 `committed`；`kv-b` 记 `skipped upstream_pending waitingOn:["kv-a"]` |
| 紧接着下一次 tick | `kv-b committed`（上游一提交就放行，没有额外唤醒写入） |
| 桩端观察 | `maxInflight=3`，三张 3 秒卡的同一次 tick 墙钟 3.57 秒（串行需 ≈9 秒） |
| evidence 行 | `kv-a 3026ms / kv-b 3034ms / kv-c 3035ms`，三窗口重叠在 `07:49:49.82`–`07:49:52.87` |

对照：修复前同一批卡的 evidence 是 `started==ended==tick 瞬时、durationMs=0`——
真实起止时间只存在于 ledger 行，这正是本次补的第五个坑。
