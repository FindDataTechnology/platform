# tide-change-db-first Specification

## Purpose
change 的「存在性」现在由 git 里的 openspec/changes/<id>/ 目录决定，带来三类空转 （docs/tide-change-batch-design.md §7）： 立案必须先 commit 到 main、泵才看得见（12-23 fix-ci 立案事故：未 commit → 泵看不见）； change dir missing：09:49 巡检实测仍有 6 个活跃 change（expose-tide-merge-admission、 facet-task-conversations、snapshot-lineage-second-source、tide-no-orphan-subprocesses、 t

## Requirements

### Requirement: PG `changes` 表是 change 状态的单一真源

change 的存在、phase、契约 SHALL 以 PG `changes` 表为准；`openspec/changes/<id>/` 下的
`proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml` MUST 由 `changes` 行渲染（等价且
幂等）。立案 MUST 只写 PG 即可在下一拍被泵发现并调度，MUST NOT 依赖先 commit/push 到 main。
文件目录缺失 MUST NOT 被判为 change 不存在。

#### Scenario: 仅 PG 立案下一拍可调度（正例）
- **WHEN** 一条新 change 仅写入 `changes` 表（未 commit、openspec 无目录）
- **THEN** 下一拍泵发现该 change 并进入 first_dispatch，同时渲染出等价三件套文件

#### Scenario: 旧文件缺失不影响调度（正例）
- **WHEN** 一个活跃 change 的 openspec 目录不存在但 `changes` 有行
- **THEN** 调度照常（不再出现 change dir missing 空转）

### Requirement: pull-plan 从 PG 派生且去掉 change-level mode

`pull-plan.json` 与调度计划 SHALL 从 PG 的 change/卡行派生，MUST NOT 依赖文件系统目录扫描
与 change-level mode 特判；既有 change 回填 MUST 幂等、行为等价。

#### Scenario: 回填幂等且无 change-level mode（正例）
- **WHEN** 运行迁移回填两次并生成 pull-plan
- **THEN** 两次结果一致，计划项由 PG 行派生且不再有 change-level mode 分类；旧实现下该例变红
