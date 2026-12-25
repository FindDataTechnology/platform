# tide-worktree-ownership Specification

## Purpose
当前 scripts/tide-drive.mjs::ensureLaneWorktree、scripts/tide-slot-worker.mjs 直接在 ~/finddata/paas-tide-drive-*-wt 建树，既没有所有权登记，也没有和 change/task/wave 的 生命周期绑定。 泵的 maintenance（scripts/tide-launch.sh）定时执行 node scripts/tide-worktree-gc.mjs --apply；tide-worktree-gc.mjs 和 tide-worktree-sweep.

## Requirements

### Requirement: Tide 只回收有所有权凭证的 worktree

任何自动/维护回收 MUST 只遍历 Tide 登记表（`tide-worktree-registry`）中的条目，
MUST NOT 扫描文件系统、MUST NOT 以目录名前缀（如 `paas-tide-drive-*-wt`）或分支名前缀
（如 `drive/*`）作为所有权判据。未登记、marker 缺失、token 不匹配或路径不在 Tide
托管根的树 MUST 出现在 keep 报告，MUST NOT 被删除。

#### Scenario: 用户手工创建的同名 worktree 永不被回收
- **WHEN** 用户在同一仓库/其他项目手工创建名为 `paas-tide-drive-foo-wt` 的 worktree，
  其分支为 `drive/foo` 且已合入，但不在 Tide 登记表中
- **THEN** 维护扫描不把它列入 reclaim；即使 `--apply` 也不删除该目录与分支

#### Scenario: marker/token 不匹配不回收
- **WHEN** 登记表存在某条目，但 worktree 专属 gitdir 内 marker 缺失或 token 与登记不一致
- **THEN** 该树 MUST 被 keep，blocker 点名 `marker_mismatch`（或同类具名原因），不得删除

### Requirement: 新 worktree 落入 Tide 托管根并原子登记

`ensureManagedWorktree` SHALL 在 `~/.facet/worktrees`（或 `TIDE_WORKTREE_ROOT`）下创建
带 generation 的独立路径；创建前写入 `creating` 登记，创建成功后写 gitdir owner marker
并转 `active`。若目标路径已存在但无 Tide 凭证，MUST 拒绝接管/覆盖并返回具名错误。
`tide-drive.mjs` 的 lane 创建与 `tide-slot-worker.mjs` 的重建 MUST 走该 helper；
历史 worktree 可只读复用但 MUST NOT 自动获得 reclaim 资格。

#### Scenario: 创建即登记且不污染工作区
- **WHEN** 通过 helper 在临时 git 仓库创建一棵受管 worktree
- **THEN** 登记表出现 `active` 条目（含 token/path/repoCommonDir/branch/changeId），
  gitdir 写有同 token marker，且 `git -C <wt> status --porcelain` 为空

#### Scenario: 未登记目录不被接管
- **WHEN** 目标托管路径已被一个普通目录（或用户手工 worktree）占用且无 Tide marker
- **THEN** helper 拒绝创建/覆盖并保留原目录；不写可回收登记

### Requirement: 主理人合并成功后只标记 retire，不在回合内删树

`stewardOneShotScript` SHALL 在 merge、openspec archive、push、post-merge admit 与
merge 卡 `review-state pass` 全部成功后，调用 `tide-worktree-maintenance.mjs --retire`
（或等价 CLI）把该路径的登记状态置为 `retire_requested` 并记录 mergeSha/changeId。
该命令 MUST 幂等；对未登记路径 MUST 安全 no-op。脚本 MUST NOT 直接执行
`git worktree remove` 或 `rm` 删除该 worktree。

#### Scenario: 合并成功后进入 retire_requested
- **WHEN** 对已登记 worktree 调用 retire 入口（或执行 steward 成功路径）并传入 mergeSha
- **THEN** 登记条目状态为 `retire_requested`，记录 mergeSha，目录仍存在

#### Scenario: 未登记路径 retire 不报错不删除
- **WHEN** 对不在登记表中的历史 worktree 路径调用 retire
- **THEN** 返回 no-op/未登记原因，退出码为 0 或约定的非致命码，目录与分支不被改动

### Requirement: 维护阶段安全回收必须通过全部复核并先归档

维护 CLI（`scripts/tide-worktree-maintenance.mjs`）SHALL 仅处理 `retire_requested`
条目，全部通过以下条件才可删除：路径在托管根内且 realpath 匹配、marker/token 匹配、
git worktree 存在未 locked、分支 tip 与合入记录一致、无活跃进程 cwd、无台账非终态任务/
活跃 claim/open wave 引用、超过静默期。删除前 MUST 先生成归档（manifest/status/
tracked.diff/staged.diff/untracked 副本）；归档或任一项检查失败 MUST keep 并具名，
不得删除。删除 MUST 使用 `git worktree remove --force`（删除后 prune），MUST 保留分支 ref，
并在 `<root>/events.jsonl` 写审计事件。

#### Scenario: 全部通过才删除并保留分支
- **WHEN** 已登记 active 树完成合并并 retire，静默期已过、无进程/台账引用、归档成功
- **THEN** 维护 `--apply` 删除该 worktree、登记转 `removed`、分支 ref 仍存在且可重新 checkout

#### Scenario: 活跃引用阻止删除
- **WHEN** 有进程 cwd 位于该 worktree，或台账存在该路径/change 的非终态任务或 open wave
- **THEN** 维护保留该树，blocker 具名（process/ledger），`--apply` 不执行删除

#### Scenario: 归档失败绝不删除
- **WHEN** 归档写入失败（如归档目录不可写）或校验失败
- **THEN** 保留 worktree 与登记状态，blocker 点名 `archive_failed`

#### Scenario: 路径复用旧登记不能删新树
- **WHEN** 同一路径被新创建的 worktree 使用（新 token/marker），旧登记条目仍残留
- **THEN** 旧 token 的回收检查失败并 keep；新树不被旧任务删除

### Requirement: 旧路径规则自动清理必须停用

`scripts/tide-launch.sh` 自动维护 MUST 调用新的
`scripts/tide-worktree-maintenance.mjs --apply`，MUST NOT 再调用
`scripts/tide-worktree-gc.mjs --apply`。旧的 `tide-worktree-gc.mjs` 不得再根据路径/分支
前缀自动删除 worktree（降级为只报告），`tide-worktree-sweep.mjs` 保持默认 dry-run，
不得接入自动删除。

#### Scenario: 启动器只接新维护入口
- **WHEN** 静态检查 `scripts/tide-launch.sh`
- **THEN** 包含 `tide-worktree-maintenance.mjs --apply`，且不再包含
  `tide-worktree-gc.mjs --apply`

#### Scenario: 旧脚本 --apply 不再批量删除
- **WHEN** 在临时仓库以 `--apply` 运行旧 `scripts/tide-worktree-gc.mjs`
- **THEN** 不执行任何工作树删除（report-only / 拒绝并提示已退役），退出码符合约定
