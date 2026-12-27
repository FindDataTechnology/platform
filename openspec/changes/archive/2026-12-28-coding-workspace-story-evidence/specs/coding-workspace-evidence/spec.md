# coding-workspace-evidence Specification

## Purpose

coding-workspace 蓝图里的 us-cw-artifacts-persist（产物留得住，归属可判）已是 ready，但没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

## ADDED Requirements

### Requirement: 工作区产物在会话结束后可由分支与记录找回并继续，且每处改动可归属到具体 agent/任务

coding-workspace 蓝图的 `us-cw-artifacts-persist` SHALL 以 `lib/workspace-artifacts.js` 与 `server/run-workbench-host.js` 在真实 git 仓库上的行为为证据对象；会话结束/工作台释放 MUST 把产物落到命名分支与 `<git-common-dir>/workspace-artifacts.jsonl` 记录（提交作者 + `Agent-Id` / `Task-Id` / `Turn-Id` trailers），恢复 MUST 在没有原会话与原工作台目录的情况下完成，审计 MUST 为每一处文件改动给出 agentId/taskId（或无归属时显式点名）；判据 MUST 可执行且不得 mock git/文件系统/会话。

#### Scenario: 产物落分支与记录，原会话结束后可在新 worktree 继续

- **WHEN** 运行 `node scripts/test-coding-workspace-stories.mjs --story us-cw-artifacts-persist --scenario A1`
- **THEN** 退出 0：真实 worktree 工作台释放后目录删除，产物提交落在 `workbench/<ref>` 分支（作者 `agent:agent-a` 且带 `Agent-Id: agent-a` / `Task-Id: task-1` trailers），记录含 schema/agentId/taskId/committed/files；`resolvePersistedArtifacts` 只凭分支/记录找回文件清单，`resumeWorkspaceFromArtifacts` 在新 worktree 完整恢复内容并继续提交；任务自行提交的 detached 工作台同样落分支并按记录归属

#### Scenario: 两个 agent 先后动手，逐文件归属到具体 agent/任务

- **WHEN** 运行 `node scripts/test-coding-workspace-stories.mjs --story us-cw-artifacts-persist --scenario A2`
- **THEN** 退出 0：agent-a 与 agent-b 依次在同一工作区保存产物后，`auditWorkspaceChanges` 对每个文件改动给出 agentId/taskId/turnId（a.txt 首次属 agent-a、后续修改属 agent-b，b.txt 属 agent-b，unattributed=0，提交作者分别为 `agent:agent-a` / `agent:agent-b`）；仅作者提交回退 `commit-author`，record-only 挂起文件按记录归属，无记录残留显式标 `unattributed` 并计数