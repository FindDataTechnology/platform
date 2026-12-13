# ci-pipeline — spec delta

## ADDED Requirements

### Requirement: 快照 CI 红判定先经一次首试失败 rerun

公开快照 CI 读面（每 ~20min 轮询）在判定快照为红之前，SHALL 对第一次尝试即失败（conclusion 不属于 success/skipped/neutral/cancelled）且尚未 rerun 过的 workflow run 执行一次 `gh run rerun <runId> --failed`，并使该轮判定不产出红判词（本轮视为「等待 rerun」）；仅当 rerun 后仍失败时，才进入既有的真红路径（写 `task.ci_red` 且退出码 1）。每个 run id 至多被 rerun 一次。

#### Scenario: 首试失败快照先 rerun 一轮再判红
- **WHEN** 快照的 check-runs 中存在 conclusion 为 failure（status completed）的 workflow run，且该 runId 尚未出现在 rerun 标记集
- **THEN** 读面 SHALL 对该 runId 执行一次 `gh run rerun --failed` 并本轮不产出红判词、不写 `task.ci_red`
- **AND** 下一轮轮询中该快照仍判定失败时，SHALL 按既有真红路径产出红判词

#### Scenario: 同一 run 第二次失败不再 rerun
- **WHEN** 某 runId 已在 rerun 标记集中（曾 rerun 过一次）且其结论仍失败
- **THEN** 读面 SHALL 不再对该 runId 触发 rerun，直接进入真红路径

#### Scenario: cancelled 快照不触发 rerun
- **WHEN** workflow run 结论为 cancelled（被取代的快照，routine lifecycle）
- **THEN** 该 run SHALL 既不进入红判定集合，也不触发 rerun

#### Scenario: dry-run 只做决策不执行
- **WHEN** 读面以 dry-run 运行且存在首试失败 run
- **THEN** 读面 SHALL 不执行 `gh run rerun`，不写任何状态，仅打印将 rerun 的 runId

### Requirement: rerun 决策为可测试的纯函数

快照 CI rerun 决策 SHALL 以独立模块（`scripts/lib/ci-rerun.mjs`）的纯函数形式实现：输入为已完成 runs 与 rerun 标记集，输出待 rerun 的 runId 列表与决策原因，可在无副作用（不执行 gh、不写状态）条件下被单测覆盖；读面模块 import 时 SHALL 不产生任何进程级副作用（`scripts/tide-ci-reader.mjs` 底部 `process.exitCode = main()` 属进程级副作用，纯逻辑 MUST 存活于新模块）。

#### Scenario: 首试失败 run 进 rerun 名单
- **WHEN** runs 含一个 completed 且 conclusion=failure 的 runId，且 rerun 标记集不含该 runId
- **THEN** 纯函数 SHALL 返回该 runId 且空 `rerun` 之外的原因为「首试失败未 rerun」类理由

#### Scenario: 空集与已标记 run 返回空
- **WHEN** runs 为空或全部 runId 已在 rerun 标记集内
- **THEN** 纯函数 SHALL 返回 `rerun: []` 且 reason 表明无可 rerun 项