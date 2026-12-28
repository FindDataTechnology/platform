# Delta for coding-workspace-evidence

## ADDED Requirements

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