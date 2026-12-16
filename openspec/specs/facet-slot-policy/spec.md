# facet-slot-policy Specification

## Purpose
TBD - created by archiving change facet-slot-policy-by-pack. Update Purpose after archive.

## Requirements

### Requirement: Per-pack slot quotas are configured by facet, ordered by the pack

槽位的**数量与比例** SHALL 由 facet 侧配置（harness.json `limits.perPack`）；
**准入顺序** SHALL 由 pack 自己的策略决定（tide 用 MODE_RANK + priority +
aging）。准入执行 MUST 经 kernel seam：pack 实现 MUST NOT 直接读写 facet 的
配置文件，admit 层 MUST NOT 重排 pack 的候选序。

#### Scenario: pack quota refuses with a named reason

- **GIVEN** `limits.perPack = {tide: 2}`，total 不限，pack=tide 已开 2 个会话
- **WHEN** 第 3 个 pack=tide 的 admit 到达
- **THEN** admit 被拒，reason=`max-pack-sessions`，durable refusal 行照落
- **AND** 同一时刻 pack=other 的 admit 照常通过

#### Scenario: exhausted pack never eats another pack's share

- **GIVEN** pack=tide 配额已满、pack=other 空闲
- **WHEN** tide 的候选在排队
- **THEN** tide 的 admit MUST NOT 占用 other 的份额；等待保持具名（拒绝行/等待态可读）

#### Scenario: single-pack configurations are byte-equivalent

- **GIVEN** harness.json 未配置 `limits.perPack`
- **WHEN** 既有调用方（无 pack 标签）继续 admit
- **THEN** 行为与现状字节等价：行上 pack 归属为 null，读取面不破
- **AND** pack 内序不受其他 pack 影响（tide MODE_RANK/priority/aging 语义不变）
