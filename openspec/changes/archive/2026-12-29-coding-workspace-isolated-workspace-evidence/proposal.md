---
stories:
  - us-cw-isolated-workspace
---

# Change: coding-workspace-isolated-workspace-evidence

## Why

`us-cw-isolated-workspace`（独立工作区，互不踩踏）的实现与可执行判据已经落地在 `lib/run-worktree.js`、`server/run-workbench-host.js`（`server/worker-slots.js` / `server/cron-runner.js` 已接线 acquire/release/preserve）、`test/isolated-workspace.test.mjs`（8 条真实 git/worktree 判据）与 `scripts/test-coding-workspace-stories.mjs`（`us-cw-isolated-workspace` A1/A2 判据），但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 的实时缺口扫描因此持续把它列为 story gap（`story:coding-workspace:us-cw-isolated-workspace`）。

本 change 只做验收收口：建立 story-evidence 载体与双侧登记，不改运行时实现，不把故事状态手改为 verified。

## Stories

- `us-cw-isolated-workspace` — 编码 agent 的每个任务/change 拿到只属于自己的工作区：两个并行任务各在自己的 worktree + 分支动手、互不可见；任务结束或回收时未收集产物先落分支或指明保留路径，不做无差别清空（r-agent / r-owner）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 声明覆盖 `us-cw-isolated-workspace.A1` / `us-cw-isolated-workspace.A2`，target 指向 `scripts/test-coding-workspace-stories.mjs` 对应 `--story` / `--scenario`。
2. 新增 `specs/coding-workspace-evidence/spec.md` 规格增量（同 capability `coding-workspace-evidence` 下的新 Requirement），写明并行隔离与未收集产物回收的判据口径。
3. `product-blueprints/coding-workspace.yaml`：为 `us-cw-isolated-workspace` 登记 `links.changes: [coding-workspace-isolated-workspace-evidence]`（`status: ready` 与故事正文/验收场景保持不变），version 2→3、updated 改为 2026-12-29，并在 history 顶部追加 v3 记录本次收口。

## 判据口径

- `us-cw-isolated-workspace.A1`：`node scripts/test-coding-workspace-stories.mjs --story us-cw-isolated-workspace --scenario A1` → 退出 0。两个并行 `acquire` 拿到不同 worktree 目录与 workbenchRef；A 写 `a.txt`、B 写 `b.txt` 后，任一方的改动不出现在对方工作区，也不泄漏进共享基线工作树；release 后两任务分别落到不同 `workbench/<ref>` 分支（分支 A 只含 `a.txt`、分支 B 只含 `b.txt`）。
- `us-cw-isolated-workspace.A2`：`node scripts/test-coding-workspace-stories.mjs --story us-cw-isolated-workspace --scenario A2` → 退出 0。worktree 工作台 release 时未收集产物先提交到 `workbench/<ref>` 分支并写 agent/task 归属记录后才删目录；sweep 回收孤儿 worktree 同样先落分支再删除；非 git 目录工作区没有分支可落时保留目录并指明保留路径，产物内容仍在。
- 补充回归：`node --test test/isolated-workspace.test.mjs` → 8 条 A1/A2 真实 git/worktree 判据全绿（含分支落失败保留目录、无产物不建分支、非 git 目录 sweep 保留等边界）。

## Non-goals

- 不重写 `lib/run-worktree.js` / `server/run-workbench-host.js` / `lib/workspace-artifacts.js` 的既有实现，不改运行时行为；
- 不改 `product-blueprints/coding-workspace.yaml` 的故事 `status`（保持 `ready`，verified 由 Tide gate/verdict 按证据判定）与故事正文/验收场景；
- 不改历史归档 change。

## Impact

- 文档/规格：`openspec/changes/coding-workspace-isolated-workspace-evidence/*`；
- 蓝图：`product-blueprints/coding-workspace.yaml`（`us-cw-isolated-workspace.links.changes` + history v3）；
- 代码/测试：无代码改动（判据与实现均已存在并真实运行）。