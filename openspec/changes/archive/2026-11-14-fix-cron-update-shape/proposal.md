## Why

上一处（`fix-cron-form-switch`）修的是「换排期形态只换了一半」。按同一条判据往下扫
`updateJob`，又量到三处：**创建面把跨字段约束校死了，编辑面只校这次传入的那个字段**。

| # | 约束 | `addJob` | `updateJob`（修前） | 症状 |
|---|---|---|---|---|
| 1 | `tool` 任务的 prompt 必须是 JSON 对象 | 拒绝 | **接受** | 从下一次触发起**每次都失败**，重试永远救不了 |
| 2 | `maxRuns` 只对循环形态有意义 | 拒绝 | **接受** | 上限永不生效（与 `maxRuns` 原缺陷同族：接受了就不认账） |
| 3 | `delayMinutes` 与 `when` 互斥 | 拒绝 | **接受** | `when` 被静默覆盖，请求里写的东西不见了 |

第 1 条不是理论风险：`fix-cell-turn-throughput` 4.1 的由来就是 2026-11-08 线上有 4 条任务
每次触发都失败在 `tool post promptTemplate must be a JSON object`，创建面因此加了这道校验——
而编辑面一直是绕得过去的。

往下追第 1 条的修法时，撞到更根本的一处：**`updateJob` 是「边改边校验」**。它拿到的
`task` 就是引擎的活记录本体（原地改，不是副本），而赋值段在部分校验之前。于是

```js
if (prompt !== undefined) task.prompt = prompt;   // ← 先改
…
throw new Error("tool post prompt must be a JSON object");  // ← 后拒（实测形状）
```

**被拒的编辑已经留在内存里的那条记录上**——盘上没写，但记录变了，别的路径一次
`saveTasks()` 就会把它写下去。实测：tool 任务的 prompt 被拒之后，`getRecord().prompt`
读到的已经是那串非法文本。`fix-cron-tz-edit-validation` 里那句「被拒之后盘上原值不变」
之所以成立，只是因为 tz 的校验恰好写在 `task.tz = …` 之前，不是因为顺序被保证了。

## What Changes

- **校验一律发生在改动记录之前**：新增的判据用**预期值**（`prospectivePrompt` /
  `prospectiveTargetType` / `prospectiveRecurring`）算，判完才进赋值段。
- 补齐三条跨字段约束的编辑面：tool 目标的 prompt 形状、`maxRuns` 要求循环形态、
  `delayMinutes` 与 `when` 互斥。
- 每条都只在**它相关的那部分被改动**时才判（`prompt`/`tool` 动了才判 tool 形状；
  给了 `maxRuns` 才判形态）。存量记录不该因为一次无关编辑被拦下——与 tz 变更
  「不改写存量坏值」同一条纪律。
- 单测从 5 条扩到 10 条：新增 ⑥ tool 形状（红）+ ⑥b 合法 JSON 仍可改（对照）、
  ⑦ 单次任务不许设上限（红）+ ⑦b 循环任务可就地设上限（对照）、⑧ 互斥冲突（红）。
  文件改名为 `scripts/test-cron-update-shape.mjs`（判据不再只关于形态）。

## Capabilities

### Modified Capabilities

- `cron-module`：`Update preserves identity and history` —— 更新后的记录 SHALL 是创建面也会
  接受的形状；被拒的更新 SHALL NOT 改动已存记录的任何字段。

## Impact

- `cron.js`：`updateJob` 的预检段（新增约 30 行）+ `delayMinutes` 互斥补 `when`。
- 测试：`scripts/test-cron-update-shape.mjs`（10 条，取代 5 条的 `test-cron-form-switch.mjs`）。
- 既有面：cron 84 条、task/fleet 119 条全绿（含 `test-cron-parity` 的 cron→interval 对照）。
- 行为变化：三处以前会被接受的编辑现在被 400 拒。**这正是目的**——但若某个客户端长期
  依赖写入非 JSON 的 tool prompt，它会在这次编辑上立刻暴露，而不是几周后以「这条任务
  从不产出」的形态暴露。

## 回滚点（硬约束②）

- 纯服务端校验顺序与三条判据 + 一个单测文件：回滚即 `git revert`，**无数据迁移、无开关、无清单改动**。
- 回滚恢复的是三处静默缺陷 + 「被拒的编辑改坏了内存里的记录」，这一点必须写进回滚说明：
  后者尤其危险，因为它不报错、也不立刻落盘，只在某次无关的 `saveTasks` 时被写下去。
