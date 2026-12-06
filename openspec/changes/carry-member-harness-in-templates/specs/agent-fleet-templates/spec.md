# Spec Delta

## ADDED Requirements

### Requirement: 模板成员可声明与保留 harness

舰队模板成员 SHALL 可携带可选 `harness` 字段（非空字符串、≤64 字符，与岗位行上限一致）。解析器 MUST 接受该字段、MUST NOT 判为未知名；缺省表示「不声明」。导出现役舰队为模板时 SHALL 保留每个成员已声明的 harness（有则发、无则省略），以导出产物为输入的迭代铸版 MUST NOT 丢失任何成员的 harness。

#### Scenario: 模板往返不丢 harness

- **WHEN** 某岗 harness 声明为 A，导出为模板再解析
- **THEN** 该岗仍带 harness=A

#### Scenario: 形状非法被拒并点名

- **WHEN** 成员的 harness 是空串或超 64 字符
- **THEN** 模板校验拒绝并点名该成员与字段