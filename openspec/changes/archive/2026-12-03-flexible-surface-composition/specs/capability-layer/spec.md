# Spec Delta

## MODIFIED Requirements

### Requirement: 能力条目由三个正交轴构成

一个能力条目 SHALL 至少携带**四个**独立字段：`origin`（取值 `pack` / `team` / `agent` / `evolved`）、`visibility`（`private` / `tenant` / `public`）、`scope`（`shared` / `pinned` / `local`）、`mutability`（`locked` / `forkable` / `editable` / `owner-only`）。四轴 MUST NOT 互相推导——同一个 `origin=pack` 的条目可以是 `private`、`local` 且 `forkable`；同一个 `origin=evolved` 的条目也可以是 `shared` 且 `locked`。缺省 `mutability` SHALL 为 `locked`。

#### Scenario: 同源能力可以有不同可见性与一致性
- **WHEN** 两个 agent 从同一个 pack 继承了同名的 skill
- **THEN** 各自条目可以有不同 `visibility` 与 `scope`，且都不影响对方

#### Scenario: 轴不可从其他轴推断
- **WHEN** 某条目 `origin=evolved`
- **THEN** 其 `visibility`、`scope`、`mutability` 取声明的值，不由 `origin` 推断出默认

#### Scenario: 缺省可变性为锁定
- **WHEN** 某 pack 来源的条目未声明 `mutability`
- **THEN** 其 `mutability` 为 `locked`，任何写入被拒并提示「fork 才能改」

### Requirement: 演化策略由使用者选择

能力层 SHALL 暴露演化策略 `mode`，取值 `manual` / `auto-low-risk` / `agent-decides`。策略 SHALL 是声明，MUST NOT 被硬编码进推导逻辑。一次能力写入是否被接受，SHALL 由**该条目自身的 `mutability`** 与策略共同决定，MUST NOT 以「`origin==="pack"` 一律拒绝」一刀切。

判定规则：`locked` 一律拒（提示 fork）；`forkable` 接受为进入 `scope=local` 的副本（带 lineage，原件不动）；`editable` 接受原地写入；`owner-only` 下 agent 写入落待审态、人类写入直接接受。

#### Scenario: 手动模式下不自动生效
- **WHEN** `mode = manual` 且 agent 提议一项能力变更
- **THEN** 该变更停在候选态，等待人决定

#### Scenario: agent 自主模式下接受写入
- **WHEN** `mode = agent-decides` 且 agent 写入一项 `scope=local` 的能力
- **THEN** 该写入被接受并出现在后续推导中

#### Scenario: 可编辑条目越过 origin 判定
- **WHEN** 一个 `origin=pack` 但 `mutability=editable` 的条目被写入
- **THEN** 写入被接受，MUST NOT 因来源是 pack 而拒绝

#### Scenario: owner-only 下 AI 写入待审
- **WHEN** 一个 `mutability=owner-only` 的条目的写入来自 agent 而非 owner
- **THEN** 写入落待审态，且生效值不变，直到 owner 接受
