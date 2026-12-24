# tide-merge-admission-dedup delta

## ADDED Requirements

### Requirement: merge_admission 的 write-on-change 去重必须键序无关

`tide admit` 的 `recordEvent` 对 `task.merge_admission` 做「同一 target 内容不变则不重写」折叠时，
MUST 用键序无关的深度比较（对象键排序后比较；数组保持元素顺序；仍忽略 `waveId` 与 undefined 值）。
同一 detail 仅键序不同（PG jsonb 规范序 vs 代码构造序）→ 判定相同 → 不写新事件；任一字段不同 → 判定不同 → 必须写。

#### Scenario: 同内容不同键序不重写

- **WHEN** 上一条 `task.merge_admission` 的 detail 从 PG jsonb 读回（键序为规范序），本次构造的 detail 内容相同但键序不同
- **THEN** 判定为「相同」，不写新事件

#### Scenario: 内容变化必须写

- **WHEN** detail 的 `missing` 多一项，或 `ok` 翻转
- **THEN** 判定为「不同」，写新事件

#### Scenario: 嵌套结构与数组

- **WHEN** detail.evidence 内对象键序不同
- **THEN** 仍判相同；数组元素顺序不同 → 判不同