# role-memory-scope Specification

## Purpose
TBD - created by archiving change tide-role-memory-scope. Update Purpose after archive.

## Requirements

### Requirement: Each role sees only the memory and knowledge its duty needs

每个岗位 SHALL 有独立的记忆命名空间（永忆 pack member project `d/tide-coding-roles/<role>`）
与知识检索白名单（facts/docs 路径域）；岗位令牌未配置时 MUST 回落共享令牌并在
prompt 明示（不静默假装隔离）。交接文件 SHALL 带 `audience`，下游岗位 prompt
MUST 只注入 audience 含自己的交接。`TIDE_MEMORY_SCOPE=0` 时全部回落现役行为
（全库检索、全部交接、共享令牌）且 prompt 字节等价。

#### Scenario: role tokens cannot cross-read own partitions

- **GIVEN** implementer 与 reviewer 各自的岗位令牌（agent scope，namespace 为各自 member project）
- **WHEN** reviewer 令牌查询 implementer own 区写入的条目
- **THEN** 查不到（grant 模型天然隔离，member token 不能经 pack 授权读兄弟私有区）
- **AND** 未配置岗位令牌的 lane prompt 含「共享身份：写入对其他岗位可见」明示行

#### Scenario: knowledge retrieval follows the role domain

- **GIVEN** 同一 change 的 implementer 与 reviewer 卡
- **WHEN** 构造各自 prompt 的「先验知识」节
- **THEN** 两节条目集合不同，且各自条目全部命中本域白名单路径
- **AND** 未知 role 回落全库检索（不回落空）

#### Scenario: handoff audience gates the next role

- **GIVEN** 一份 `audience: [reviewer]` 的 handoff 文件
- **WHEN** verifier 卡构造 prompt
- **THEN** 该文件不出现在 verifier 的 READ THESE FIRST 节
- **AND** `TIDE_MEMORY_SCOPE=0` 时全部交接重新可见且 prompt 与现役字节等价
