# Proposal

## Why

团队 serving 的**配额扣费按扣费时刻重算 day，而不是调用所属 day**：`chargeUsage` 用 `dayKey(now)` 定位 `team_call_usage` 行；调用跨 UTC 午夜后，UPDATE 命中不存在的新日行，`changes=0`，整笔 charge 失败，调用被判 `quota_aborted`，用量不进任何一天。

事实链（`paas/server/`，以 gitee/main 为准）：

- `team-serving-quota.js:138-151`：`const day = dayKey(now)` 后条件 UPDATE `... AND day = ?`。
- `team-serving.js:200-214`：`slot = takeCallSlot(...)` 返回 `{callId, day?}`；`:222-229` 的 charge 丢弃 `slot.day`，用当前 `now()`。
- 测试 `test-team-serving-quota.mjs:146-155` 只测日界新调用。

**失败场景**：调用 23:59 开始、00:01 结束。`takeCallSlot` 在旧日建行；`chargeUsage` 用新日 `dayKey` 更新 ⇒ `changes=0` ⇒ `quota_aborted`/`undelivered`；旧日 `team_calls` 用量保持 0，新日也无记录。用户调用失败且用量凭空消失。

## What Changes

- **用调用所属 day。** `chargeUsage` SHALL 接收并使用 `slot.day`（与 `team_calls.day` 一致）；MUST NOT 按扣费时刻重新计算。
- **跨日一致。** 整个调用生命周期（slot、mid-stream、finish）SHALL 使用同一 day 键。
- **补负例自证（旧实现必红）：**
  1. 23:59→00:01 ⇒ 按开始日扣费、调用完成、用量落旧日；旧实现 aborted + 0 ⇒ 红。
  2. 同日调用行为不变（正例）。
  3. 配额超限仍正确拒绝（正例）。
  4. finishCall 状态与用量一致。
- **不改**：日界定义/时区；配额上限；其他车道。

非目标：不改变日界策略（仍 UTC/既有）；不改前端；不回溯历史。

## Capabilities

### Modified Capabilities

无 spec 行为变更（`skip_specs: true`）：`team-serving-quota` 已要求「一次调用只归一天、跨日不丢账」；本 change 修 day 来源。

## Impact

- `team-serving.js`/`team-serving-quota.js`：day 传递。
- 测试：跨日负例；旧实现先红。
- 发版：paas 发布通道。
- 不在本 change 内：日界策略、配额、前端。

## 证据

- `git show gitee/main:server/team-serving-quota.js | sed -n '132,154p'`
- `git show gitee/main:server/team-serving.js | sed -n '198,232p'`
