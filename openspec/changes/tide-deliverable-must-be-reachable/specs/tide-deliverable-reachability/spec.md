# tide-deliverable-reachability

## ADDED Requirements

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
