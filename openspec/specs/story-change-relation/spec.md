# story-change-relation Specification

## Purpose
定义 story 与 change 的多对多关系台账：双方各自登记指向对方的 id、机器可读、可反查，解耦（不复述内容）但强制（新 change 无 story 必须显式豁免）。

## Requirements

### Requirement: 多对多、双向登记

story 与 change 的关系 SHALL 为多对多：一个 change 可关注多个 story，一个 story 可由多个 change 落地。关系 SHALL 在两侧登记：蓝图侧 `user_stories[].links.changes[]` 写 change id 数组；change 侧 proposal 的 frontmatter `stories:` 写 story id 数组。两侧 MUST 相互一致（A 声称关联 B 则 B 的登记必须含 A），不一致 SHALL 被校验器报出。

#### Scenario: 一 change 多 story

- **WHEN** 某 change 的 proposal `stories: [S1, S2]`
- **THEN** 蓝图侧 S1 与 S2 的 `links.changes` 均含该 change id；反查两故事都指向它

#### Scenario: 一 story 多 change

- **WHEN** story S1 由 change C1（后端）与 C2（前端）共同落地
- **THEN** S1.links.changes == [C1, C2]；两 change 的 stories 均含 S1

#### Scenario: 单侧登记即红

- **WHEN** change 声称 `stories: [S1]` 而 S1.links.changes 不含该 change
- **THEN** 校验器非零退出并指名不一致的两侧

### Requirement: 关系解耦（只写 id，不复述）

两侧的登记 SHALL 只写对方 id（change id / story id），MUST NOT 复述对方的内容（标题、状态、验收）。story 的内容权威在蓝图 YAML；change 的内容权威在其 openspec 目录。改一侧内容 MUST NOT 要求同步另一侧。

#### Scenario: 改故事内容不动 change

- **WHEN** 人修订某 story 的 `so_that` 文案（不改 acceptance 结构）
- **THEN** 关联 change 的 proposal 无需修改（关系只记 id）

### Requirement: 新 change 必须有 story 或显式豁免

任何新建 change 的 proposal SHALL 含 `stories:` 字段：要么为非空 story id 数组（至少一条），要么为 `story: none` 加 `story_exempt_reason`（如「纯基础设施/工具链，不直接服务用户故事」）。二者皆无 SHALL 被闸判红。基础设施类豁免 SHALL 可被审计（列出全部豁免及其理由）。

#### Scenario: 无 story 无豁免即红

- **WHEN** 新 change 的 proposal 既无 `stories:` 也无 `story: none`
- **THEN** 闸非零退出并提示两条路径

#### Scenario: 豁免可审计

- **WHEN** 变更使用 `story: none` 加理由
- **THEN** 审计视图列出全仓所有豁免与理由（不隐藏）

### Requirement: 关系可反查（读面）

系统 SHALL 提供反查：给定 story 列出全部关联 change 及其状态；给定 change 列出关注的全部 story。反查 SHALL 读两侧数据计算，MUST NOT 维护第三份关系副本。

#### Scenario: 故事到 change 反查

- **WHEN** 查询 story S1
- **THEN** 返回 [C1, C2] 及其各自 gate 状态（读台账实时计算）

#### Scenario: change 到故事反查

- **WHEN** 查询 change C1
- **THEN** 返回 [S1, S2] 及其状态
