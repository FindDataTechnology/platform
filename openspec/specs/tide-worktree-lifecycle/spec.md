# tide-worktree-lifecycle Specification

## Purpose
TBD - created by archiving change add-worktree-lifecycle. Update Purpose after archive.

## Requirements

### Requirement: drive 已合并且真净的 worktree 被判定为可回收

worktree 回收判定 SHALL 由无副作用纯函数
`reclaimableWorktrees({ worktrees, isMerged, dirtyOf })` 给出：`worktrees` 为
`{path, branch}[]`，`isMerged({branch})` 回答分支是否已合入集成线，`dirtyOf({path, ref})`
返回该树**真脏**文件（已扣除幻影与忽略面）。返回 `{reclaim, keep}`：仅当分支已合入、
且真脏文件为空、且路径落在 `~/finddata/paas-tide-drive-*-wt` 约定根内时，该树进入
`reclaim`；否则进入 `keep` 且 `blockers` 点名未合入/真脏文件/越界三类原因之一。
函数 MUST NOT 执行 git、文件删除或 sqlite 等副作用，可被 `node --test` 零副作用覆盖。

#### Scenario: 分支未合入的树保留
- **WHEN** 某 drive 树的分支不是集成线的祖先（`isMerged` 返回 false）
- **THEN** 该树 MUST 出现在 `keep`，`blockers.merged` 为 false

#### Scenario: 真脏文件阻止回收并点名
- **WHEN** 某已合并树的 `dirtyOf` 返回 `["scripts/a.mjs"]`
- **THEN** 该树 MUST 出现在 `keep`，`blockers.dirty` 含 `scripts/a.mjs`，MUST NOT 进 `reclaim`

#### Scenario: 幻影脏不阻止回收（负向对照）
- **WHEN** 某已合并树的 `git status` 报改动，但每项内容 hash 等于集成线版本
  （`dirtyOf` 返回 `[]`）
- **THEN** 该树 SHALL 进 `reclaim`

#### Scenario: 越界树不自动回收
- **WHEN** 已合并且真净的树路径不在 `paas-tide-drive-*-wt` 约定根内
- **THEN** 该树 MUST 出现在 `keep`，`blockers.outOfRoot` 为 true

### Requirement: tide worktree sweep 为回收判定提供 git 注入口

存在 `tide worktree sweep` 命令（`scripts/tide-worktree-sweep.mjs`），SHALL 读取
`git worktree list --porcelain`、以 `git merge-base --is-ancestor <branch> <ref>`
作 `isMerged`、以「逐文件 `hash-object` vs `<ref>:<path>` 相等即幻影」作 `dirtyOf`，
并把二者喂给 `reclaimableWorktrees`。`ref` 缺省为 `integrate/tide`（`--ref` 可覆盖）；
忽略面至少含 `.facet-acp-sessions.json`、`node_modules/`、`.facet-home/`。
输出 SHALL 逐行打印每棵树的归类，keep 行点名其阻塞项。

#### Scenario: 幻影感知的脏判定接入 sweep
- **WHEN** 某已合入树的唯一改动是内容等于集成线的幻影文件与 `.facet-acp-sessions.json`
- **THEN** sweep 把它归入 reclaim，打印行不以它作 keep

#### Scenario: keep 行点名阻塞项
- **WHEN** 某已合入树有真脏文件 `scripts/a.mjs`
- **THEN** sweep 的 keep 行包含该文件路径

### Requirement: sweep 默认只报告，显式开关才真删且限速

`--dry-run` 或 `TIDE_WORKTREE_AUTORECLAIM` 未设为 `1` 时，sweep SHALL 只打印
reclaim/keep 清单并以 0 退出，MUST NOT 删除任何目录。设为 `1` 时 SHALL 以
`git worktree remove`（不带 `--force`）逐棵回收 `reclaim` 集，每轮至多 5 棵
（`--limit` 可覆盖），单棵失败 SHALL 打印原因并继续，MUST NOT 中断整轮；
分支 ref MUST 保留（`git worktree add` 可拉回）。

#### Scenario: dry-run 不删任何树
- **WHEN** 运行 `tide worktree sweep --dry-run` 且存在可回收树
- **THEN** 命令打印可回收清单并以 0 退出，工作树目录数与运行前相同

#### Scenario: 默认（未开开关）只报告
- **WHEN** 运行 sweep 且 `TIDE_WORKTREE_AUTORECLAIM` 未设
- **THEN** 输出与 `--dry-run` 等价，MUST NOT 执行 `git worktree remove`

#### Scenario: 开关开启按限速真删
- **WHEN** `TIDE_WORKTREE_AUTORECLAIM=1` 且 `reclaim` 集有 8 棵
- **THEN** 本轮至多删除 5 棵，余下 3 棵留在清单供下一轮；被删树的分支 ref 仍可由
  `git worktree add` 拉回

### Requirement: drive 轮尾回收扫描不阻断派发

`tide drive` 非 dry-run 轮 SHALL 在派发循环之后执行一次 worktree 回收扫描与
`tide worktree sweep` 相同的判定；扫描/回收的任何异常 SHALL 只打印警告，
MUST NOT 改变本轮派发结果或 drive 的退出码。扫描结果 SHALL 以 kind=`drive.worktree_sweep`、
wave_id=`drive` 的事件落 `wave_events`（detail 含 reclaimed 与 kept 计数），
与上一条同 kind 事件 detail 相同 SHALL NOT 重复写入。

#### Scenario: 扫描失败不影响派发
- **WHEN** 轮尾扫描因 git 命令失败抛错，而本轮有 2 张卡待派
- **THEN** drive 仍完成 2 张卡派发，退出码与无扫描时相同，并打印一条警告

#### Scenario: 结果事件幂等
- **WHEN** 连续两轮扫描得到相同的 reclaimed/kept 计数
- **THEN** 只写一条 `drive.worktree_sweep` 事件
