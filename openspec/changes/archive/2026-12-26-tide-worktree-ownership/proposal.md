---
story: none
story_exempt_reason: "纯工具/测试基建：worktree 生命周期=调度与资源治理机制面，不直接对应单一产品故事；产品故事由现有蓝图承接"
---
# Proposal: tide-worktree-ownership

## Why（现状与风险）

- 当前 `scripts/tide-drive.mjs::ensureLaneWorktree`、`scripts/tide-slot-worker.mjs` 直接在
  `~/finddata/paas-tide-drive-*-wt` 建树，既没有所有权登记，也没有和 change/task/wave 的
  生命周期绑定。
- 泵的 maintenance（`scripts/tide-launch.sh`）定时执行
  `node scripts/tide-worktree-gc.mjs --apply`；`tide-worktree-gc.mjs` 和
  `tide-worktree-sweep.mjs` 都以路径前缀/分支前缀（`paas-tide-drive-*-wt`、`drive/*`）作为
  识别 Tide worktree 的依据。用户同时在别的项目/同仓手工建了名字相似的 worktree 时，
  存在误判和误删风险。
- 2026-12-22 清理后仍残留大量历史 worktree；它们有些是 Tide 早期没有登记时创建的，
  无法用现有路径规则证明归属。
- 现有 `add-worktree-lifecycle` 归档规范只定义了「已合并且真净 + 路径约定」的回收，
  没有所有权、marker、合并阶段生命周期、归档前置和并发保护。

## What Changes

1. **Tide 托管根与所有权登记表（1.1）**
   - 新增 `scripts/lib/tide-worktree-registry.mjs`，定义 Tide 托管根
     `~/.facet/worktrees`（可被 `TIDE_WORKTREE_ROOT` 覆盖）、路径生成、每棵树一条原子
     JSON 登记记录（token/state/path/repoCommonDir/branch/changeId/waveId/taskId/
     createdAt/retireRequestedAt/mergeSha/archiveDir）。
   - 创建后在该 worktree 专属 gitdir 写 owner marker（不污染工作区），记录 token 与路径。
   - 纯函数 `assessManagedWorktree(entry, facts)` 输出 `reclaim`/`keep` 及具名 blockers；
     **只遍历登记表，不扫描文件系统**。

2. **Tide 创建入口统一登记（1.2）**
   - `scripts/tide-drive.mjs` 的 lane 创建/复用、`scripts/tide-slot-worker.mjs` 的坏树重建
     统一调用 registry helper，新树落在 Tide 托管根下，创建即登记。
   - 历史 worktree 仍可被读取/复用，但绝不会因此获得自动 reclaim 资格；未登记路径不碰。
   - 若同一路径已有未登记目录/非 Tide marker，拒绝接管，不覆盖、不删除。

3. **主理人合并后标记 retire，维护阶段安全回收（1.3）**
   - `scripts/tide-run-backlog.mjs::stewardOneShotScript` 在合并、归档、post-merge admit
     和 merge 卡 pass 全部成功后，调用新的 `tide worktree retire`（幂等）把登记状态置为
     `retire_requested`，记录 mergeSha/changeId/mergeTaskId。**不在主理人回合内删树**。
   - 新增 `scripts/tide-worktree-maintenance.mjs`（`--apply` / 默认报告）：
     只读取登记表；对 `retire_requested` 逐项复核 token/marker/realpath/托管根、
     git worktree 存在且未 locked、分支 tip 仍已合入、无活跃进程/任务/claim/open wave 引用、
     已过静默期；全部通过后先归档 diff/untracked/status/manifest，归档成功再
     `git worktree remove --force`（只删 tree，保留 branch ref），记录审计事件；
     任何一项判不出或失败 → keep 并具名，不删。
   - `scripts/tide-launch.sh` 的 maintenance 改用新 CLI 的 `--apply`；旧
     `tide-worktree-gc.mjs --apply` 从自动维护中移除，旧脚本降级为只报告（不再按路径/分支
     名 grep 自动删）；`tide-worktree-sweep.mjs` 保持 dry-run-only。

4. **负向测试与验收（1.1–1.5）**
   - 所有新逻辑用 `node --test` 覆盖：未登记/用户手工同名树不动、marker/token 不匹配不动、
     未合入/有新提交不动、有活跃进程或非终态任务不动、归档失败不删、路径复用旧 token 失效、
     分支 ref 保留、幂等。

## Non-Goals

- **不自动清理、不自动 adopt 现有历史 worktree**；它们继续只读保留，等人工显式处理。
- 不删除分支 ref；不改 git 对象；不修改用户其他目录的 worktree。
- 不在主理人 agent 回合内直接 rm/remove worktree。
- 不改 `lib/run-worktree.js` 的 run-workbench 域。

## 判据摘要

- `node --test scripts/test-tide-worktree-registry.mjs`、`test-tide-worktree-maintenance.mjs`、
  `test-tide-worktree-creation.mjs`、`test-tide-worktree-retire-wire.mjs` 全绿；
- `openspec validate tide-worktree-ownership --strict` rc=0；
- 静态检查：新 maintenance 被 `tide-launch.sh` 调用，旧 `tide-worktree-gc.mjs --apply` 不再出现；
  steward 脚本包含条件化的 `worktree retire`。