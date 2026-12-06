# Spec Delta — capability-layer

## ADDED Requirements

### Requirement: 并集去重不得丢归属

团队视角的能力并集 SHALL 为每条条目保留**全部**贡献它的岗位标识（`memberRefs`），MUST NOT 只保留第一个贡献者。去重 MAY 减少重复展示，MUST NOT 被用来把共享能力归给单个岗位。

#### Scenario: 两岗共享一个技能

- **WHEN** 某技能同时被岗位 A 与岗位 B 的声明覆盖
- **THEN** 该条目携带 A 与 B 两个成员标识

#### Scenario: 单岗能力仍单标识

- **WHEN** 某能力只被一个岗位覆盖
- **THEN** 该条目只携带该岗位标识

### Requirement: 读面可按岗位解析

团队能力读面 SHALL 支持按岗位（`scope=team` + `memberRef`）得到该岗位的能力面，使调用方能回答"这个岗拿到了什么"。团队查询的每条条目 SHALL 携带完整的成员集合，调用方可据此分组。

#### Scenario: 按岗位查询

- **WHEN** 调用方以 `memberRef` 请求某岗位的能力面
- **THEN** 返回只属于该岗位的条目集合

#### Scenario: 团队查询带归属

- **WHEN** 调用方请求团队能力面且不按岗位
- **THEN** 每条条目带完整的成员集合，调用方可据此分组

### Requirement: 未解析条目不得在团队视角静默消失

团队视角合并各成员推导时，成员的未解析声明 SHALL 汇总进结果（带成员标识），MUST NOT 因只物化已解析项而把「解析不到」丢成空列表。

#### Scenario: 未解析进团队汇总

- **WHEN** 两岗各有声明了 pack 未提供的技能
- **THEN** 团队面的 `unresolved` 携带两个条目且各带自己的成员标识