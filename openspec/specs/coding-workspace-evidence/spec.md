# coding-workspace-evidence Specification

## Purpose
coding-workspace 蓝图里的 us-cw-artifacts-persist（产物留得住，归属可判）已是 ready，但没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

## Requirements

### Requirement: 工作区产物在会话结束后可由分支与记录找回并继续，且每处改动可归属到具体 agent/任务

coding-workspace 蓝图的 `us-cw-artifacts-persist` SHALL 以 `lib/workspace-artifacts.js` 与 `server/run-workbench-host.js` 在真实 git 仓库上的行为为证据对象；会话结束/工作台释放 MUST 把产物落到命名分支与 `<git-common-dir>/workspace-artifacts.jsonl` 记录（提交作者 + `Agent-Id` / `Task-Id` / `Turn-Id` trailers），恢复 MUST 在没有原会话与原工作台目录的情况下完成，审计 MUST 为每一处文件改动给出 agentId/taskId（或无归属时显式点名）；判据 MUST 可执行且不得 mock git/文件系统/会话。

#### Scenario: 产物落分支与记录，原会话结束后可在新 worktree 继续

- **WHEN** 运行 `node scripts/test-coding-workspace-stories.mjs --story us-cw-artifacts-persist --scenario A1`
- **THEN** 退出 0：真实 worktree 工作台释放后目录删除，产物提交落在 `workbench/<ref>` 分支（作者 `agent:agent-a` 且带 `Agent-Id: agent-a` / `Task-Id: task-1` trailers），记录含 schema/agentId/taskId/committed/files；`resolvePersistedArtifacts` 只凭分支/记录找回文件清单，`resumeWorkspaceFromArtifacts` 在新 worktree 完整恢复内容并继续提交；任务自行提交的 detached 工作台同样落分支并按记录归属

#### Scenario: 两个 agent 先后动手，逐文件归属到具体 agent/任务

- **WHEN** 运行 `node scripts/test-coding-workspace-stories.mjs --story us-cw-artifacts-persist --scenario A2`
- **THEN** 退出 0：agent-a 与 agent-b 依次在同一工作区保存产物后，`auditWorkspaceChanges` 对每个文件改动给出 agentId/taskId/turnId（a.txt 首次属 agent-a、后续修改属 agent-b，b.txt 属 agent-b，unattributed=0，提交作者分别为 `agent:agent-a` / `agent:agent-b`）；仅作者提交回退 `commit-author`，record-only 挂起文件按记录归属，无记录残留显式标 `unattributed` 并计数

### Requirement: 并行任务各自独占工作区与分支，互不可见；未收集产物回收前先落分支或指明保留路径

coding-workspace 蓝图的 `us-cw-isolated-workspace` SHALL 以 `lib/run-worktree.js`、`server/run-workbench-host.js`（由 `server/worker-slots.js` / `server/cron-runner.js` 接线）在真实 git 仓库 + 真实 worktree + 真实磁盘上的行为为证据对象：两个并行任务 MUST 各自拿到独立的 worktree 目录、独立的 workbenchRef 与分支，任一方的改动 MUST NOT 出现在对方工作区、对方分支或共享基线工作树；任务结束或回收（release / sweep）时若工作区仍有未收集产物，MUST 先落命名分支并写归属记录，落不了分支（非 git 目录工作区或落分支失败）时 MUST 保留目录并指明保留路径，MUST NOT 无差别清空；判据 MUST 可执行且不得 mock git/文件系统。

#### Scenario: 两个并行任务同时改同一仓的不同文件，各在自己的工作区/分支动手

- **GIVEN** 同一 git 仓库上两个并行任务各自需要改不同文件（`a.txt` / `b.txt`）
- **WHEN** 运行 `node scripts/test-coding-workspace-stories.mjs --story us-cw-isolated-workspace --scenario A1`
- **THEN** 退出 0：两个并行 `acquire` 的任务得到不同 worktree 目录与 workbenchRef（后端为 worktree）；A 写 `a.txt`、B 写 `b.txt` 后，A 工作区无 `b.txt`、B 工作区无 `a.txt`、共享基线工作树两者皆无；release 后两任务分别落到不同 `workbench/<ref>` 分支，分支 A 只含 `a.txt`、分支 B 只含 `b.txt`，互不含对方改动

#### Scenario: 任务结束或回收时工作区仍有未收集产物，先落分支或指明保留路径

- **GIVEN** 一个任务结束时工作区仍有未收集产物（以及被 kill 留下的孤儿 worktree、非 git 目录工作区）
- **WHEN** 运行 `node scripts/test-coding-workspace-stories.mjs --story us-cw-isolated-workspace --scenario A2`
- **THEN** 退出 0：worktree 工作台 release 时未收集产物先提交到 `workbench/<ref>` 分支并写入 agent/task 归属记录后才删目录；sweep 回收孤儿 worktree 同样先落分支再删除；非 git 目录工作区没有分支可落时保留原目录并在结果中指明保留路径，产物内容仍在
