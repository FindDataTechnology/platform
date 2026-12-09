# tide-task-dispatch Specification

## Purpose
TBD - created by archiving change tide-turn-convergence. Update Purpose after archive.

## Requirements

### Requirement: 每轮回合携带可判定的结束证据

派发侧 SHALL 为每一轮回合取得三件证据：适配器上报的 `stopReason`、派发侧对工作区的交付观察、任务卡自带的交付声明（`deliverable: required | none`，缺省 `required`）。回合结果 SHALL 以 `{ text, stopReason, deliverable, round }` 形状交回派发；`deliverable` MUST 由持有 `cwd` 的派发侧探测后回填，runner MUST NOT 自行宣称交付。本要求 MUST NOT 改变 ACP 回合协议（一条 `session/prompt` 对应一个 `stopReason`）。

#### Scenario: 回合结果带 stopReason 与交付观察

- **WHEN** 一轮 ACP 回合正常返回
- **THEN** 派发收到该轮的 `stopReason`、非空或为空的 `text`、以及派发侧回填的 `deliverable` 观察，三者一并进入收敛判定

### Requirement: 收敛判据只看 stopReason、交付观察与任务声明，不看文本

收敛判定 SHALL 由一个纯函数给出，输入只有 `stopReason`、交付观察与任务声明，输出 MUST 是 `converged`、`not_converged`、`inconclusive` 之一。判据 MUST NOT 以文本非空、文本长度或文本内容作为收敛依据；文本只可作为续跑提示词的进度材料。交付观察为「判不了」（非 git 工作区、cwd 缺失、git 不可用）时判据 MUST 输出 `inconclusive`，派发 MUST NOT 因此把回合记为失败。

#### Scenario: 只回开场白且无交付 → 不收敛

- **WHEN** 一轮回合以 `stopReason=end_turn` 结束、任务声明需要交付、而工作区白名单文件零变更且分支相对基线零新提交
- **THEN** 判据输出 `not_converged`，理由为「只有开场白、无交付」

#### Scenario: 白名单文件变更或分支提交 → 收敛

- **WHEN** 工作区白名单内至少一个文件相对基线有变更，或分支相对基线至少领先一个提交
- **THEN** 判据输出 `converged`，无论该轮文本长短

#### Scenario: 声明无需交付的问答任务 → 收敛

- **WHEN** 任务卡声明 `deliverable: none` 且回合以 `end_turn` 结束
- **THEN** 判据输出 `converged`，不要求工作区有任何文件变更

#### Scenario: 交付观察不可用 → 判不了，不判失败

- **WHEN** 工作区不是 git worktree 或探测不可执行
- **THEN** 判据输出 `inconclusive`，派发按既有行为结算，不记 `failed`、不记 `incomplete`

### Requirement: 不收敛在同一 attempt 内续跑，轮数有上限且可配置

`not_converged` 时派发 SHALL 在**同一 attempt**（同一 claim，不重新 claim、不增加 attempt）内续跑下一轮，续跑提示词 MUST 说明「进度不完整，请继续」并携带上一轮的结束状态、交付观察与末尾进度。轮数上限 MUST 可配置，默认 3；上限为 0 时 MUST 退化为单轮、不判收敛（回滚开关）。

#### Scenario: 首轮开场白，续跑后收敛

- **WHEN** 第 1 轮判 `not_converged`、第 2 轮产生白名单文件变更
- **THEN** 派发在同一 attempt 内发起第 2 轮，第 2 轮判 `converged` 后按 `ok` 结算，`attempt` 不变

#### Scenario: 轮数上限耗尽仍不收敛 → incomplete

- **WHEN** 达到轮数上限而每轮都判 `not_converged`
- **THEN** 派发以 `settleTask(reason:"incomplete")` 结算：任务落 `ready`（MUST NOT 是 `done`），该 reason MUST NOT 计入失败率，读面标签为「未跑完」

### Requirement: 每轮收敛理由与交付观察可追溯

派发 SHALL 在每一轮把收敛结论写入 `task_events`（kind `task.convergence`），明细至少含轮次、判定、理由、`stopReason` 与交付观察（白名单命中文件、分支领先提交数、全部改动文件）。结算 evidence SHALL 含最终收敛判定与交付观察，使「跑了没跑完」与「被外部打断」在证据面可区分。

#### Scenario: 事件面能读出每轮依据

- **WHEN** 一次派发经历 3 轮且以 `incomplete` 结算
- **THEN** `task_events` 含 3 条 `task.convergence`（逐轮判定/理由/观察）与一条 `task.settled`（reason=`incomplete`、`countsAsFailure=false`）
