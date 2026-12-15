# tide-card-context-priming Specification

## Purpose
TBD - created by archiving change tide-card-context-priming. Update Purpose after archive.

## Requirements

### Requirement: Cards carry prior knowledge retrieved from the workspace fact and doc libraries

runner 构造卡 prompt 时 SHALL 从工作区事实树与文档库检索相关先验（slug 匹配优先、
≤N 条、每条带来源相对路径）并注入「先验知识」块；无命中 MUST NOT 注入空块；库不
存在 MUST 具名跳过（context_primer_library_missing）且不阻断派发；
`TIDE_CONTEXT_PRIMING=0` MUST 与现状字节等价。检索面只读。

#### Scenario: matching knowledge is injected with sources

- **GIVEN** 事实树中存在与 change 家族/白名单模块相关的条目
- **WHEN** runner 构造该卡 prompt
- **THEN** prompt 含先验知识块，每条带来源路径
- **AND** 负例：无命中时不注入任何占位

#### Scenario: missing library degrades loudly

- **GIVEN** 干净机器（无 facts/ 无 docs/）
- **WHEN** 构造 prompt
- **THEN** 跳过注入并记 `context_primer_library_missing` 一行，不阻断派发
- **AND** 关闭开关时 prompt 与现状字节相同
