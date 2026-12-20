# tide-worktree-gc-change-match delta

## ADDED Requirements

### Requirement: worktree GC 的 change 匹配 MUST 对 `tide-` 前缀归一

`scripts/tide-worktree-gc.mjs` 的 `reclaimDecision()` 在比对 lane 分支 slug（`drive/<slug>`，slug 已剥离
`tide-` 前缀）与 change id 时，SHALL 先对两边做 `tide-` 前缀归一（`norm(s) = s.replace(/^tide-/, "")`）
再做相等/前缀相容判定；activeChanges 或 liveChanges 命中（归一后）的 change MUST 返回 `ok:false`，不得进入
回收候选。

#### Scenario: A1 active 命中（tide- 前缀不丢）

- **WHEN** `reclaimDecision({ branch: "drive/pull-plan-priority-fidelity", activeChanges: new Set(["tide-pull-plan-priority-fidelity"]), liveChanges: new Set(), archivedChanges: new Set(), dirtyPaths: ["scripts/test-pull-plan-priority-fidelity.mjs"], inMain: () => false })` 被调用
- **THEN** 返回 `ok === false`（change still active），不返回 archive/回收候选

#### Scenario: A2 live 命中（活车道不回收）

- **WHEN** `activeChanges` 为空、`liveChanges: new Set(["tide-pull-plan-priority-fidelity"])`，分支为 `drive/pull-plan-priority-fidelity`
- **THEN** 返回 `ok === false`（lane alive）

#### Scenario: A3 非 tide- 前缀 change 回归不变

- **WHEN** 分支为 `drive/crawl-capability-portable`、change 为 `crawl-capability-portable`：分别在 active / archived+clean / dirty 未收编三种情形调用 `reclaimDecision`
- **THEN** 结果与修复前一致：active → ok:false；archived 且 dirty 全在 main → ok:true；dirty 未在 main → ok:true 且带 `archive` 列表