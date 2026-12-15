# tide-deliverable-reachability Specification

## Purpose
TBD - created by archiving change tide-deliverable-must-be-reachable. Update Purpose after archive.

## Requirements

### Requirement: 收敛探针核对交付可达性

判定 `deliverable_observed` MUST 同时证明交付存在于某个可达 ref
（lane 分支 / 集成线 / baseSha 之后的本地 ref），通过
`git cat-file -e <ref>:<path>` 任一命中。仅凭工作区脏文件数 MUST NOT 判为已交付。
不可达时 MUST 记 `deliverable_unreachable` 并点名在任何 ref 上都找不到的文件。

#### Scenario: 临时树幽灵交付被拒（负例）
- **WHEN** worker 只在临时 worktree 写文件、未提交进任何持久 ref
- **THEN** 探针不判 observed，卡按未交付处理并点名文件

#### Scenario: 正常 lane 分支提交仍 observed
- **WHEN** worker 提交进 lane 分支
- **THEN** 探针照旧判 observed（既有行为不变）

#### Scenario: 白名单外判定不回归
- **WHEN** 有提交但文件在白名单外
- **THEN** 判定与改动前逐字节一致

### Requirement: 无 tasks.yaml 的 legacy change 不派编号行

drive 对没有 tasks.yaml 的 legacy change MUST 只调度 legacy 三卡行
（`bl-<cid>` / `bl-<cid>--review` / `bl-<cid>--verify`）；台账中形如
`bl-<cid>--<N.N>` 的编号行 SHALL 被 skip 并点名
`orphan: no tasks.yaml declares numbered cards`——runner 在无 plan 的树上永远
建不出编号卡，照派会形成「起完即退→下一拍再派」的死循环泵送。

#### Scenario: 编号孤儿行被 skip 而非派发（负例）
- **WHEN** 一个 legacy change 的台账里有 `--1.1` 编号行且工作树无 tasks.yaml
- **THEN** drive 不派它，skip 理由点名 orphan

#### Scenario: plan 收编后编号行恢复可派
- **WHEN** 该 change 的 tasks.yaml 被收编进 main
- **THEN** 同一编号行成为合法计划卡，正常参与调度
