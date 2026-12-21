# tide-blocked-conclusion-flows-back delta

## ADDED Requirements

### Requirement: 回合 BLOCKED 结论必须落台账并被消费，不能静默回 ready

卡以 `reason=ok` 结算且 `evidenceRef.text` 是 blocked 结论（去空白后以 `**BLOCKED(` / `BLOCKED(` / `STOP(` 开头，
或含以 `STOP(` 开头的行）时，台账 MUST 写 `task.blocked_verdict` 事件（conclusion 摘要 ≤200 字 + attempt）。
同一 task 同一 conclusion 摘要连续 ≥2 次时，卡 MUST 置 `blocked`（`blocked_by: repeat_blocked_verdict`），
不再在下一拍被原样重派。

#### Scenario: 第一次 BLOCKED 结论留痕

- **WHEN** `settleTask(taskId, { reason: "ok", evidenceRef: { text: "**BLOCKED(pre_existing_dirt)** — …" } })`
- **THEN** 存在 `task.blocked_verdict` 事件；卡仍 `ready`

#### Scenario: 同结论第二次 → blocked

- **WHEN** 同一 task 再来一次相同 conclusion 的 BLOCKED 结算
- **THEN** 卡状态为 `blocked`，事件 detail 含 `blocked_by: repeat_blocked_verdict`

#### Scenario: 普通结算不误伤

- **WHEN** `evidenceRef.text` 为「已完成 / DONE: …」类普通文本
- **THEN** 不写 `task.blocked_verdict`，行为与现状一致（`ok → ready`）

### Requirement: 下一轮派发 prompt 必须携带上一轮结论

构造任意卡（implement / review / verify / steward / merge）的 prompt 时，若该 task 的 `evidence_ref.text` 非空，
prompt MUST 包含「上一轮结论」段并附该文本（截断 ≤2000 字）。

#### Scenario: 重派 prompt 带头上一轮结论

- **WHEN** task 的 `evidence_ref.text` 为 `**BLOCKED(pre_existing_dirt)** — …` 而再次被派发
- **THEN** 生成的 prompt 含「上一轮结论」字样与该文本片段
