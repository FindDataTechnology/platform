---
stories:
  - us-cw-artifacts-persist
---

# coding-workspace 产物持久与归属故事证据：1 条 ready 故事 · 2 场景

## Stories

- us-cw-artifacts-persist

## Why

coding-workspace 蓝图里的 `us-cw-artifacts-persist`（产物留得住，归属可判）已是 ready，但没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

能力的落地实现已在本仓存在：`lib/workspace-artifacts.js` 提供 `preserveWorkspaceArtifacts` / `resolvePersistedArtifacts` / `resumeWorkspaceFromArtifacts` / `auditWorkspaceChanges`（分支 + `.git/workspace-artifacts.jsonl` 记录 + 提交作者与 Agent-Id/Task-Id/Turn-Id trailers），`lib/run-worktree.js` 与 `server/run-workbench-host.js` 在释放工作台前自动把产物落分支并按 agent/task 归属，`server/worker-slots.js` / `server/cron-runner.js` 的回合收尾已接线。缺的是把这些行为写成按故事场景可复跑的判据并走完 Tide 证据链。

## What Changes

1. `scripts/test-coding-workspace-stories.mjs`：`us-cw-artifacts-persist` 的 2 条场景判据（真实 git 仓库 + 真实 worktree 工作台 + 真实磁盘，不 mock git/fs/会话）。
2. `openspec/changes/coding-workspace-story-evidence/acceptance.yaml`：2 条 dotted 场景声明（`us-cw-artifacts-persist.A1` / `us-cw-artifacts-persist.A2`）。
3. 蓝图 `product-blueprints/coding-workspace.yaml` 故事双侧登记（`links.changes` 挂本 change，版本 1→2；status 保持 ready，不手改 verified）。

## 判据口径

- `us-cw-artifacts-persist.A1`：工作台 acquire 后写入多个文件，release 删除 worktree 目录；断言 `workbench/<ref>` 分支推进且提交作者=`agent:agent-a`、带 `Agent-Id: agent-a` / `Task-Id: task-1` trailers；`.git/workspace-artifacts.jsonl` 记录 schema/agentId/taskId/committed/files 齐全；`resolvePersistedArtifacts` 只凭分支/记录找回文件清单，`resumeWorkspaceFromArtifacts` 在新 worktree 恢复内容并可继续提交（不依赖原会话存活）；另验任务自行在 detached 工作台提交的产物同样落分支并按记录归属；不存在的分支必须判失败。
- `us-cw-artifacts-persist.A2`：agent-a 与 agent-b 先后在同一工作区提交（B 改 A 的文件并新增文件）；`auditWorkspaceChanges` 对每个文件改动给出 agentId/taskId/turnId：a.txt 首次归 agent-a、后续修改归 agent-b，b.txt 归 agent-b，unattributed=0，两个提交作者分别为 `agent:agent-a` / `agent:agent-b`；边界自证：仅作者提交回退 `commit-author`（agent-carol），无记录残留显式 `unattributed` 且计数，`commit:false` record-only 挂起文件按记录归属到 agent-d/task-d。

## 非目标

- 不重写 `lib/workspace-artifacts.js` 的既有实现，不在本仓伪造会话存活或 git 之外的外部环境。
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。
- 不改历史归档 change。