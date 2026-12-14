# Spec Delta

## ADDED Requirements

### Requirement: 未归类档在读面上有保留 slug 与筛选入口

读面 SHALL 以一个**不在词表内**的保留 slug 暴露「未归类」档，其计数 SHALL 等于 `domains` 为空的在架条目数。计数为 0 时该档 MUST NOT 呈现（与词表项同律）。以该保留 slug 作为 `domain` 筛选值时，列表 SHALL 返回全部 `domains` 为空的条目，且该分支 MUST NOT 与任何正向领域筛选同时生效。

#### Scenario: 分面呈现未归类档

- **WHEN** 在架条目里有 21 个未声明任何领域
- **THEN** 分面出现一个「未归类」入口，计数为 21，且它不出现在词表 chip 之中

#### Scenario: 计数为零时不呈现

- **WHEN** 所有在架条目都声明了至少一个领域
- **THEN** 分面不出现「未归类」入口（不呈现计数为 0 的空档）

#### Scenario: 按未归类筛选

- **WHEN** 访客以保留 slug 作为 `domain` 筛选
- **THEN** 列表只返回 `domains` 为空的条目，且不混入任何已声明领域的条目

#### Scenario: 保留 slug 不可被作者声明

- **WHEN** 一份 manifest 或策展请求把保留 slug 当作领域声明
- **THEN** 它被拒绝，因为该 slug 不在词表内——未归类是一个状态，不是一个可选值
