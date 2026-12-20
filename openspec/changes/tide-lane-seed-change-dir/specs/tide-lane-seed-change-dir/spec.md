# tide-lane-seed-change-dir delta

## ADDED Requirements

### Requirement: lane worktree 缺 change 目录时从派发源树补齐计划面文件

`tide-run-backlog` 在计算 `hasSpec` 之前 SHALL 调用 `seedLaneChangeDir`：当 lane worktree 的
`openspec/changes/<change>` 不存在、而派发源树（`planRootRepo`）的同名目录存在时，把计划面文件
（`.openspec.yaml` / `proposal.md` / `tasks.yaml` / `design.md` / `acceptance.yaml` / `specs/`）复制进
lane worktree（`notes/` 除外）；目标目录已存在时 MUST NOT 覆盖；两处都不存在时 MUST NOT 新建目录
（保持 change_dir_missing 原语义）。

#### Scenario: 源树有 change 目录、lane 树缺（未跟踪的新立项）→ 补齐

- **WHEN** `seedLaneChangeDir({ repoRoot: lane树, planRootRepo: 源树, change: "demo" })` 被调用，源树
  `openspec/changes/demo/` 有 `.openspec.yaml`、`proposal.md`、`tasks.yaml`、`acceptance.yaml`、`specs/` 与
  `notes/old.md`，lane 树没有该目录
- **THEN** 返回 `seeded: true`；lane 树 `openspec/changes/demo/` 下计划面文件齐备且内容与源树一致；
  `notes/` 不被复制；随后 `hasSpec` 为 true

#### Scenario: lane 树已有 change 目录 → 不覆盖

- **WHEN** lane 树已有 `openspec/changes/demo/proposal.md`（内容与源树不同）
- **THEN** 返回 `seeded: false, reason: "exists"`，lane 树文件原样保留

#### Scenario: 两处都没有 → 不建目录

- **WHEN** 源树与 lane 树都没有 `openspec/changes/demo`
- **THEN** 返回 `seeded: false, reason: "missing"`，lane 树不出现空目录，既有 change dir missing 警告与
  拒绝语义不变